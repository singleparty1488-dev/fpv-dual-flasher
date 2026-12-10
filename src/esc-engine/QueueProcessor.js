
class NotEnoughDataError extends Error {
  constructor(message = "Недостаточно данных для полного кадра.") {
    super(message);
    this.name = "NotEnoughDataError";
  }
}

class TimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = "TimeoutError";
  }
}

class QueueProcessor {
  constructor() {
    this.buffer = new Uint8Array(0);
    this.commands = [];
    this.currentCommand = null;
    this.processing = false;
    this.closed = false;
  }

  appendBuffer(first, second) {
    const result = new Uint8Array(
      first.length + second.length
    );

    result.set(first, 0);
    result.set(second, first.length);

    return result;
  }

  addData(data) {
    if (this.closed || !data || !data.length) return;

    const incoming = data instanceof Uint8Array
      ? data
      : new Uint8Array(data);

    this.buffer = this.appendBuffer(
      this.buffer,
      incoming
    );

    this.processCurrent();
  }

  addCommand(transmit, receive = null, timeout = 1000) {
    if (this.closed) {
      return Promise.reject(
        new Error("Очередь команд закрыта.")
      );
    }

    return new Promise((resolve, reject) => {
      this.commands.push({
        transmit,
        receive,
        timeout,
        resolve,
        reject,
        timer: null,
        settled: false
      });

      this.processCommands();
    });
  }

  async processCommands() {
    if (this.processing || this.closed) return;

    this.processing = true;

    try {
      while (!this.closed && !this.currentCommand && this.commands.length) {
        const command = this.commands.shift();

        this.buffer = new Uint8Array(0);
        this.currentCommand = command;

        try {
          await command.transmit();

          if (this.currentCommand !== command) continue;

          if (!command.receive) {
            this.finishCommand(command, null, true);
            continue;
          }

          command.timer = setTimeout(() => {
            if (this.currentCommand !== command) return;

            this.finishCommand(
              command,
              new TimeoutError(
                "Timed out after " + command.timeout + "ms"
              )
            );
          }, command.timeout);

          this.processCurrent();
        } catch (error) {
          this.finishCommand(command, error);
        }
      }
    } finally {
      this.processing = false;
    }
  }

  processCurrent() {
    const command = this.currentCommand;

    if (
      !command ||
      !command.receive ||
      command.settled ||
      !this.buffer.length
    ) {
      return;
    }

    const incoming = this.buffer;

    try {
      command.receive(
        incoming,
        result => {
          if (this.currentCommand !== command) return;

          this.finishCommand(command, null, result);
        },
        error => {
          if (this.currentCommand !== command) return;

          if (error instanceof NotEnoughDataError) {
            return;
          }

          this.finishCommand(command, error);
        }
      );
    } catch (error) {
      if (error instanceof NotEnoughDataError) return;

      this.finishCommand(command, error);
    }
  }

  finishCommand(command, error, result) {
    if (
      this.currentCommand !== command ||
      command.settled
    ) {
      return;
    }

    command.settled = true;

    if (command.timer) {
      clearTimeout(command.timer);
    }

    this.currentCommand = null;
    this.buffer = new Uint8Array(0);

    if (error) {
      command.reject(error);
    } else {
      command.resolve(result);
    }

    this.processCommands();
  }

  close() {
    if (this.closed) return;

    this.closed = true;

    if (this.currentCommand) {
      const command = this.currentCommand;

      if (command.timer) {
        clearTimeout(command.timer);
      }

      command.settled = true;
      command.reject(
        new Error("Очередь закрыта.")
      );
    }

    this.currentCommand = null;

    while (this.commands.length) {
      const command = this.commands.shift();

      command.settled = true;
      command.reject(
        new Error("Очередь закрыта.")
      );
    }

    this.buffer = new Uint8Array(0);
  }
}

export {
  NotEnoughDataError,
  TimeoutError,
  QueueProcessor
};
