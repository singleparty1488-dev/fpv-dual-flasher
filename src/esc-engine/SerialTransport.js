
import { QueueProcessor } from "./QueueProcessor";

export default class SerialTransport {
  constructor(getWriter, timeout = 1800) {
    if (typeof getWriter !== "function") {
      throw new Error("SerialTransport: getWriter должен быть функцией.");
    }

    this.getWriter = getWriter;
    this.timeout = timeout;
    this.queue = new QueueProcessor();
    this.closed = false;
  }

  executeCommand(buffer, receive = null, timeout = this.timeout) {
    if (this.closed) {
      return Promise.reject(new Error("Соединение закрыто."));
    }

    const data = buffer instanceof Uint8Array
      ? buffer
      : new Uint8Array(buffer);

    return this.queue.addCommand(
      async () => {
        if (this.closed) {
          throw new Error("Соединение закрыто.");
        }

        const writer = this.getWriter();

        if (!writer) {
          throw new Error("USB writer недоступен.");
        }

        await writer.write(data);
      },
      receive,
      timeout
    );
  }

  onData(data) {
    if (this.closed || !data) return;

    this.queue.addData(
      data instanceof Uint8Array
        ? data
        : new Uint8Array(data)
    );
  }

  close() {
    if (this.closed) return;

    this.closed = true;
    this.queue.close();
  }
}
