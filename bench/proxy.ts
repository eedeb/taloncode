// Cache bench proxy: sits between Talon Code and OpenAI/Jev, logs every request's token usage and cost, finds where the
// prompt prefix changed since the last request, and refuses to forward once the spend cap is reached.
//
//   OPENAI_API_KEY=... JEV_API_KEY=... BENCH_CAP_USD=0.9 bun bench/proxy.ts
//   point Talon Code at  http://127.0.0.1:8898/<label>/v1  (OpenAI)  and  .../<label>/v1/systemone  (Jev)
//
// Prices are gpt-6.1-terra per million tokens: input 1.00, cached input 0.05, cache write 1.25 (30m), output 5.00.
import fs from "node:fs"
import path from "node:path"
import { createHash } from "node:crypto"

const OUT = process.env.BENCH_OUT ?? path.resolve(import.meta.dirname, "out")
const CAP = Number(process.env.BENCH_CAP_USD ?? "0.9")
const PORT = Number(process.env.BENCH_PORT ?? 8898)
const OPENAI = process.env.BENCH_OPENAI_URL ?? "https://api.openai.com"
const JEV = process.env.BENCH_JEV_URL ?? "https://api.typesafe.ai"
const KEY = process.env.OPENAI_API_KEY ?? ""
const JEVKEY = process.env.JEV_API_KEY ?? ""
if (!KEY || !JEVKEY) throw new Error("set OPENAI_API_KEY and JEV_API_KEY for the proxy")
fs.mkdirSync(OUT, { recursive: true })

const PRICE = { input: 1.0, cached: 0.05, write: 1.25, output: 5.0 }
const spendFile = path.join(OUT, "spend.json")
const spent = () => (fs.existsSync(spendFile) ? JSON.parse(fs.readFileSync(spendFile, "utf8")).usd : 0) as number
const addSpend = (usd: number) => fs.writeFileSync(spendFile, JSON.stringify({ usd: spent() + usd }))
const h = (v: unknown) => createHash("sha1").update(typeof v === "string" ? v : JSON.stringify(v)).digest("hex").slice(0, 10)

const last = new Map<string, string[]>() // label+session -> item hashes of the previous request
const seq = new Map<string, number>()

function log(label: string, row: object) {
  fs.mkdirSync(path.join(OUT, label), { recursive: true })
  fs.appendFileSync(path.join(OUT, label, "requests.jsonl"), JSON.stringify(row) + "\n")
}

Bun.serve({
  port: PORT,
  hostname: "127.0.0.1",
  idleTimeout: 255,
  async fetch(req) {
    const url = new URL(req.url)
    const m = url.pathname.match(/^\/([\w.-]+)(\/v1\/.*)$/)
    if (!m) return new Response("bad path", { status: 404 })
    const [, label, rest] = m
    const raw = new Uint8Array(await req.arrayBuffer())
    const enc = req.headers.get("content-encoding")
    const text = new TextDecoder().decode(enc === "zstd" ? Bun.zstdDecompressSync(raw) : enc === "gzip" ? Bun.gunzipSync(raw) : raw)

    const headers = new Headers(req.headers)
    for (const k of ["host", "content-length", "accept-encoding", "connection"]) headers.delete(k)
    headers.set("accept-encoding", "identity")

    if (rest.endsWith("/systemone")) {
      headers.set("authorization", `Bearer ${JEVKEY}`)
      headers.set("content-encoding", "identity")
      const t0 = Date.now()
      const r = await fetch(JEV + rest, { method: "POST", headers, body: text })
      const body = await r.text()
      log(label, { kind: "jev", ms: Date.now() - t0, status: r.status, bytes: text.length })
      return new Response(body, { status: r.status, headers: { "content-type": "application/json" } })
    }

    if (!rest.endsWith("/responses")) {
      // anything else (model lists): forward without a charge
      headers.set("authorization", `Bearer ${KEY}`)
      const r = await fetch(OPENAI + rest, { method: req.method, headers, body: req.method === "GET" ? undefined : raw })
      return new Response(await r.arrayBuffer(), { status: r.status, headers: { "content-type": r.headers.get("content-type") ?? "application/json" } })
    }

    if (spent() >= CAP) {
      return Response.json({ error: { message: `bench spend cap of $${CAP} reached`, type: "insufficient_quota", code: "bench_cap" } }, { status: 429 })
    }

    if (!text.trim()) return Response.json({ ok: true }) // probe
    const body = JSON.parse(text)
    // Production adds a cache key itself (the meter's prompt_cache_key); an agent run without one is not representative.
    let sendText = text
    if (!body.prompt_cache_key && process.env.BENCH_CACHE_KEY !== "off") {
      body.prompt_cache_key = `bench-${label}`
      sendText = JSON.stringify(body)
    }
    // The production meter moves the system message's live block (plan, clock) to the end of the request, so a plan tick
    // doesn't rewrite the whole conversation (FreeBusiness meter/proxy.py: _move_live_context). Mirror it for FreeClaw runs.
    const LIVE = "\n\n--- live context (refreshed every turn) ---\n"
    if (process.env.BENCH_MOVE_LIVE !== "off" && Array.isArray(body.input) && body.input.length > 1) {
      const head = body.input[0]
      const txt = typeof head?.content === "string" ? head.content : Array.isArray(head?.content) ? head.content[0]?.text : undefined
      if ((head?.role === "system" || head?.role === "developer") && typeof txt === "string" && txt.includes(LIVE)) {
        const i = txt.indexOf(LIVE)
        const stable = txt.slice(0, i), live = txt.slice(i + LIVE.length)
        if (live.trim()) {
          const first = Array.isArray(head.content) ? { ...head, content: [{ ...head.content[0], text: stable }] } : { ...head, content: stable }
          body.input = [first, ...body.input.slice(1), { role: head.role, content: LIVE.trim() + "\n" + live }]
          sendText = JSON.stringify(body)
        }
      }
    }
    const model: string = body.model
    const key = `${label}/${body.prompt_cache_key ?? ""}/${model}`
    // Fingerprint the prompt as an ordered list: tools, then every input item. The first index that differs from the
    // previous request in the same session is where the provider's prefix cache stops matching.
    const items: string[] = [h(body.tools ?? null), h({ i: body.instructions ?? null, r: body.reasoning ?? null, t: body.text ?? null })]
    for (const it of body.input ?? []) items.push(h(it))
    const prev = last.get(key)
    let shared = 0
    if (prev) while (shared < prev.length && shared < items.length && prev[shared] === items[shared]) shared++
    last.set(key, items)
    const n = (seq.get(label) ?? 0) + 1
    seq.set(label, n)

    headers.set("authorization", `Bearer ${KEY}`)
    headers.set("content-encoding", "identity")
    const t0 = Date.now()
    if (process.env.BENCH_DUMP === "on") {
      fs.mkdirSync(path.join(OUT, label, "bodies"), { recursive: true })
      fs.writeFileSync(path.join(OUT, label, "bodies", `${String(n).padStart(3, "0")}.json`), sendText)
    }
    const up = await fetch(OPENAI + rest, { method: "POST", headers, body: sendText })
    if (!up.ok || !up.body) {
      const err = await up.text()
      log(label, { kind: "openai", n, model, status: up.status, error: err.slice(0, 300) })
      return new Response(err, { status: up.status, headers: { "content-type": "application/json" } })
    }

    const decoder = new TextDecoder()
    let tail = ""
    let finished = false
    const finish = (how: string) => {
      if (finished) return
      finished = true
      const done = tail.lastIndexOf('"type":"response.completed"')
      let usage: any
      if (done >= 0) {
        const start = tail.lastIndexOf("data: ", done)
        try { usage = JSON.parse(tail.slice(start + 6, tail.indexOf("\n", done)))?.response?.usage } catch {}
      }
      const input = usage?.input_tokens ?? 0
      const cached = usage?.input_tokens_details?.cached_tokens ?? 0
      const output = usage?.output_tokens ?? 0
      const fresh = input - cached
      const usd = (fresh * PRICE.write + cached * PRICE.cached + output * PRICE.output) / 1e6 // writes charged: worst case
      const usdNoWrite = (fresh * PRICE.input + cached * PRICE.cached + output * PRICE.output) / 1e6
      addSpend(usd)
      log(label, {
        kind: "openai", n, model, how, ms: Date.now() - t0, effort: body.reasoning?.effort ?? null,
        items: items.length, sharedItems: prev ? shared : null, firstChanged: prev && shared < Math.min(prev.length, items.length) ? shared : null,
        input, cached, fresh, output, reasoning: usage?.output_tokens_details?.reasoning_tokens ?? 0,
        usd: +usd.toFixed(6), usdNoWrite: +usdNoWrite.toFixed(6), cumulative: +spent().toFixed(4),
      })
    }
    const reader = up.body.getReader()
    const stream = new ReadableStream<Uint8Array>({
      async pull(ctl) {
        const { done, value } = await reader.read()
        if (done) { finish("end"); ctl.close(); return }
        tail = (tail + decoder.decode(value, { stream: true })).slice(-3_000_000)
        ctl.enqueue(value)
      },
      cancel(reason) { finish("cancelled"); return reader.cancel(reason) },
    })
    return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } })
  },
})
console.log(`bench proxy on :${PORT}, cap $${CAP}, spent so far $${spent().toFixed(4)}`)
