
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
      return Promise.reject(
        new Error("SerialTransport: соединение закрыто.")
      );
    }

    return this.queue.addCommand(
      async () => {
        const writer = this.getWriter();

        if (!writer) {
          throw new Error("SerialTransport: USB writer недоступен.");
        }

        await writer.write(buffer);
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
    this.closed = true;
  }
}
