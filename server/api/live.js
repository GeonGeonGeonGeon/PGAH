// 바뀐 것을 화면에 바로 알린다(server-sent events). 무엇이 바뀌었는지만 보내고 내용은 화면이 다시 읽는다.
const GATHER_MS = 150;
const BEAT_MS = 20_000;

export class Live {
  #clients = new Set(); #changed = new Set(); #timer = null;

  constructor(hub, { hello }) {
    this.hello = hello;
    hub.on('change', (issueId) => {
      this.#changed.add(issueId ?? 0);
      this.#timer ??= setTimeout(() => { this.#timer = null; const issues = [...this.#changed]; this.#changed.clear(); this.send('change', { issues }); }, GATHER_MS);
    });
    setInterval(() => { for (const response of this.#clients) response.write(': \n\n'); }, BEAT_MS).unref();
  }

  get watched() { return this.#clients.size > 0; }
  send(event, data) { for (const response of this.#clients) response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); }

  open(request, response) {
    response.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store', connection: 'keep-alive' });
    response.write(`retry: 1000\nevent: hello\ndata: ${JSON.stringify(this.hello())}\n\n`);
    this.#clients.add(response);
    request.on('close', () => this.#clients.delete(response));
  }
}
