
import { NotEnoughDataError } from "./QueueProcessor.js";

const MSP = {
  API_VERSION: 1,
  FC_VARIANT: 2,
  FC_VERSION: 3,
  BOARD_INFO: 4,
  BUILD_INFO: 5,

  FEATURE_CONFIG: 36,
  SENSOR_CONFIG: 96,

  STATUS: 101,
  RAW_IMU: 102,
  MOTOR: 104,
  BATTERY_STATE: 130,
  UID: 160,

  SET_MOTOR: 214,
  SET_PASSTHROUGH: 245,

  MSP2_SENSOR_CONFIG_ACTIVE: 0x300A,
  MSP2_GYRO_SENSOR_ACTIVE: 0x300D
};

const FEATURES = [
  "RX_PPM",
  null,
  "INFLIGHT_ACC_CAL",
  "RX_SERIAL",
  "MOTOR_STOP",
  "SERVO_TILT",
  "SOFTSERIAL",
  "GPS",
  null,
  "SONAR",
  "TELEMETRY",
  null,
  "3D",
  "RX_PARALLEL_PWM",
  "RX_MSP",
  "RSSI_ADC",
  "LED_STRIP",
  "DISPLAY"
];

export default class Msp {
  constructor(serial) {
    if (typeof serial !== "function") {
      throw new Error("Msp: serial должен быть функцией.");
    }

    this.serial = serial;
    this.logCallback = null;
    this.version = null;
    this.unsupported = false;
    this.motorsSpinning = false;
    this.speedBufView = new Uint8Array(16);
    this.lastReceivedTimestamp = 0;
  }

  setLogCallback(callback) {
    this.logCallback = callback;
  }

  addLogMessage(message, params) {
    if (this.logCallback) {
      this.logCallback(message, params);
    }
  }

  encodeV1(command, data = []) {
    const payload = Array.from(data);

    if (
      payload.length > 255 ||
      !Number.isInteger(command) ||
      command < 0 ||
      command > 254
    ) {
      throw new Error("Некорректная команда MSP V1.");
    }

    const out = new Uint8Array(6 + payload.length);

    out[0] = 36;
    out[1] = 77;
    out[2] = 60;
    out[3] = payload.length;
    out[4] = command;

    let checksum = out[3] ^ out[4];

    payload.forEach((value, index) => {
      out[5 + index] = value & 0xFF;
      checksum ^= value & 0xFF;
    });

    out[out.length - 1] = checksum;

    return out.buffer;
  }

  crc8(data, start, end) {
    let crc = 0;

    for (let i = start; i < end; i++) {
      crc ^= data[i];

      for (let bit = 0; bit < 8; bit++) {
        crc = (crc & 0x80)
          ? ((crc << 1) ^ 0xD5) & 0xFF
          : (crc << 1) & 0xFF;
      }
    }

    return crc;
  }

  encodeV2(command, data = []) {
    const payload = Array.from(data);

    if (
      payload.length > 65535 ||
      !Number.isInteger(command) ||
      command < 0 ||
      command > 65535
    ) {
      throw new Error("Некорректная команда MSP V2.");
    }

    const out = new Uint8Array(9 + payload.length);

    out[0] = 36;
    out[1] = 88;
    out[2] = 60;
    out[3] = 0;
    out[4] = command & 0xFF;
    out[5] = (command >> 8) & 0xFF;
    out[6] = payload.length & 0xFF;
    out[7] = (payload.length >> 8) & 0xFF;

    payload.forEach((value, index) => {
      out[8 + index] = value & 0xFF;
    });

    out[out.length - 1] = this.crc8(
      out,
      3,
      out.length - 1
    );

    return out.buffer;
  }

  async send(command, data = [], timeout = 1800) {
    const buffer = command <= 254
      ? this.encodeV1(command, data)
      : this.encodeV2(command, data);

    return this.serial(
      buffer,
      (incoming, resolve, reject) => {
        this.read(incoming, resolve, reject, command);
      },
      timeout
    );
  }

  read(data, resolve, reject, expectedCommand) {
    const bytes = data instanceof Uint8Array
      ? data
      : new Uint8Array(data);

    let incompleteFrame = false;

    for (let i = 0; i < bytes.length - 1; i++) {
      if (bytes[i] !== 36) continue;

      // MSP V1
      if (bytes[i + 1] === 77) {
        if (bytes.length - i < 6) {
          incompleteFrame = true;
          continue;
        }

        const direction = bytes[i + 2];
        const length = bytes[i + 3];
        const command = bytes[i + 4];
        const total = length + 6;

        if (bytes.length - i < total) {
          incompleteFrame = true;
          continue;
        }

        let checksum = length ^ command;

        for (let j = 0; j < length; j++) {
          checksum ^= bytes[i + 5 + j];
        }

        if (checksum !== bytes[i + total - 1]) {
          continue;
        }

        if (command !== expectedCommand) {
          i += total - 1;
          continue;
        }

        if (direction === 33) {
          this.unsupported = true;
          reject(
            new Error(
              "Полётник не поддерживает MSP-команду " + command
            )
          );
          return;
        }

        if (direction !== 62) {
          continue;
        }

        const payload = bytes.slice(
          i + 5,
          i + total - 1
        );

        const result = this.processData(command, payload);

        if (result === null) {
          reject(new Error("Некорректные данные MSP V1."));
          return;
        }

        this.unsupported = false;
        this.lastReceivedTimestamp = Date.now();

        resolve(result);
        return;
      }

      // MSP V2
      if (bytes[i + 1] === 88) {
        if (bytes.length - i < 9) {
          incompleteFrame = true;
          continue;
        }

        const length =
          bytes[i + 6] |
          (bytes[i + 7] << 8);

        const total = length + 9;

        if (bytes.length - i < total) {
          incompleteFrame = true;
          continue;
        }

        const frame = bytes.slice(i, i + total);

        if (
          this.crc8(frame, 3, total - 1) !==
          frame[total - 1]
        ) {
          continue;
        }

        const direction = frame[2];

        const command =
          frame[4] |
          (frame[5] << 8);

        if (command !== expectedCommand) {
          i += total - 1;
          continue;
        }

        if (direction === 33) {
          this.unsupported = true;

          reject(
            new Error(
              "Полётник не поддерживает MSP V2-команду " + command
            )
          );

          return;
        }

        if (direction !== 62) {
          continue;
        }

        const payload = frame.slice(8, total - 1);

        const result = this.processData(command, payload);

        if (result === null) {
          reject(new Error("Некорректные данные MSP V2."));
          return;
        }

        this.unsupported = false;
        this.lastReceivedTimestamp = Date.now();

        resolve(result);
        return;
      }
    }

    if (incompleteFrame) {
      reject(new NotEnoughDataError());
      return;
    }

    reject(new NotEnoughDataError());
  }

  processData(command, payload) {
    const length = payload.length;

    const data = new DataView(
      payload.buffer,
      payload.byteOffset,
      payload.byteLength
    );

    switch (command) {
      case MSP.API_VERSION: {
        if (length < 3) return null;

        this.version =
          `${data.getUint8(1)}.${data.getUint8(2)}.0`;

        return {
          mspProtocolVersion: data.getUint8(0),
          apiVersion: this.version
        };
      }

      case MSP.FC_VARIANT: {
        if (length < 4) return null;

        return {
          flightControllerIdentifier:
            String.fromCharCode(...payload.slice(0, 4))
        };
      }

      case MSP.FC_VERSION: {
        if (length < 3) return null;

        return {
          flightControllerVersion:
            `${data.getUint8(0)}.${data.getUint8(1)}.${data.getUint8(2)}`
        };
      }

      case MSP.BOARD_INFO: {
        if (length < 4) return null;

        return {
          boardIdentifier:
            String.fromCharCode(...payload.slice(0, 4)),
          boardVersion:
            length >= 6
              ? data.getUint16(4, true)
              : null
        };
      }

      case MSP.BUILD_INFO: {
        return {
          buildInfo: String.fromCharCode(...payload)
        };
      }

      case MSP.RAW_IMU: {
        if (length < 18) return null;

        const readVector = offset => [
          data.getInt16(offset, true),
          data.getInt16(offset + 2, true),
          data.getInt16(offset + 4, true)
        ];

        return {
          accelerometer: readVector(0),
          gyro: readVector(6),
          magnetometer: readVector(12),
          received: true
        };
      }

      case MSP.SENSOR_CONFIG: {
        if (length < 3) return null;

        return {
          accelerometerHardware: data.getUint8(0),
          barometerHardware: data.getUint8(1),
          magnetometerHardware: data.getUint8(2),

          rangefinderHardware:
            length >= 4 ? data.getUint8(3) : null,

          opticalflowHardware:
            length >= 5 ? data.getUint8(4) : null,

          pitotHardware:
            length >= 6 ? data.getUint8(5) : null
        };
      }

      case MSP.STATUS: {
        if (length < 11) return null;

        const activeSensors = data.getUint16(4, true);

        return {
          cycleTime: data.getUint16(0, true),
          i2cError: data.getUint16(2, true),
          activeSensors,

          sensorFlags: {
            gyro: Boolean(activeSensors & (1 << 0)),
            accelerometer: Boolean(activeSensors & (1 << 1)),
            barometer: Boolean(activeSensors & (1 << 2))
          },

          mode: data.getUint32(6, true),
          currentProfile: data.getUint8(10)
        };
      }

      case MSP.MSP2_SENSOR_CONFIG_ACTIVE: {
        if (length < 7) return null;

        const sensorValue = index => {
          const value = data.getUint8(index);
          return value === 0xFF ? null : value;
        };

        return {
          detectedSensors: {
            gyro: sensorValue(0),
            accelerometer: sensorValue(1),
            barometer: sensorValue(2),
            magnetometer: sensorValue(3),
            rangefinder: sensorValue(4),
            opticalflow: sensorValue(5),
            pitot: sensorValue(6)
          }
        };
      }

      case MSP.MSP2_GYRO_SENSOR_ACTIVE: {
        if (length < 1) return null;

        const gyroCount = data.getUint8(0);

        if (length < gyroCount + 1) return null;

        return {
          gyroCount,
          gyros: Array.from(
            payload.slice(1, gyroCount + 1)
          )
        };
      }

      case MSP.MOTOR: {
        if (length % 2 !== 0) return null;

        const motors = [];

        for (let i = 0; i < length; i += 2) {
          motors.push(data.getUint16(i, true));
        }

        return motors;
      }

      case MSP.FEATURE_CONFIG: {
        if (length < 4) return null;

        const bits = data.getUint32(0, true);
        const result = {};

        FEATURES.forEach((name, index) => {
          if (name) {
            result[name] = !!(bits & (1 << index));
          }
        });

        return result;
      }

      case MSP.BATTERY_STATE: {
        if (length < 8) return null;

        return {
          cellCount: data.getUint8(0),
          capacity: data.getUint16(1, true),
          voltage: data.getUint8(3) / 10,
          drawn: data.getUint16(4, true),
          amps: data.getUint16(6, true) / 100
        };
      }

      case MSP.UID: {
        if (length < 12) return null;

        return {
          uid: [
            data.getUint32(0, true),
            data.getUint32(4, true),
            data.getUint32(8, true)
          ]
        };
      }

      case MSP.SET_PASSTHROUGH: {
        return {
          connectedESCs: length
            ? data.getUint8(0)
            : 0
        };
      }

      default:
        return null;
    }
  }

  getApiVersion() {
    return this.send(MSP.API_VERSION);
  }

  getFcVariant() {
    return this.send(MSP.FC_VARIANT);
  }

  getFcVersion() {
    return this.send(MSP.FC_VERSION);
  }

  getBoardInfo() {
    return this.send(MSP.BOARD_INFO);
  }

  getBuildInfo() {
    return this.send(MSP.BUILD_INFO);
  }

  getStatus() {
    return this.send(MSP.STATUS);
  }

  getRawImu() {
    return this.send(MSP.RAW_IMU);
  }

  getSensorConfig() {
    return this.send(MSP.SENSOR_CONFIG);
  }

  getActiveSensorConfig() {
    return this.send(MSP.MSP2_SENSOR_CONFIG_ACTIVE);
  }

  getActiveGyroSensors() {
    return this.send(MSP.MSP2_GYRO_SENSOR_ACTIVE);
  }

  getUid() {
    return this.send(MSP.UID);
  }

  getMotorData() {
    return this.send(MSP.MOTOR);
  }

  getBatteryState() {
    return this.send(MSP.BATTERY_STATE);
  }

  getFeatures() {
    return this.send(MSP.FEATURE_CONFIG);
  }

  setMotor(params) {
    return this.send(MSP.SET_MOTOR, params);
  }

  set4WayIf() {
    return this.send(MSP.SET_PASSTHROUGH);
  }

  spinMotor(motor, speed) {
    if (
      !Number.isInteger(motor) ||
      motor < 1 ||
      motor > 8
    ) {
      throw new Error("Некорректный номер мотора.");
    }

    if (
      !Number.isInteger(speed) ||
      speed < 0 ||
      speed > 65535
    ) {
      throw new Error("Некорректная скорость мотора.");
    }

    this.motorsSpinning = true;

    const offset = (motor - 1) * 2;

    this.speedBufView[offset] = speed & 0xFF;
    this.speedBufView[offset + 1] =
      (speed >> 8) & 0xFF;

    return this.setMotor(this.speedBufView);
  }

  spinAllMotors(speed) {
    if (
      !Number.isInteger(speed) ||
      speed < 0 ||
      speed > 65535
    ) {
      throw new Error("Некорректная скорость мотора.");
    }

    this.motorsSpinning = true;

    for (let i = 0; i < 16; i += 2) {
      this.speedBufView[i] = speed & 0xFF;
      this.speedBufView[i + 1] =
        (speed >> 8) & 0xFF;
    }

    return this.setMotor(this.speedBufView);
  }

  async stopAllMotors() {
    if (!this.motorsSpinning) return;

    const features = await this.getFeatures();

    const stopSpeed =
      features && features["3D"] ? 1500 : 0;

    const result = await this.spinAllMotors(stopSpeed);

    this.motorsSpinning = false;

    return result;
  }
}

export { MSP };
