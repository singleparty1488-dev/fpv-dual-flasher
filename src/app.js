
import SerialTransport from "./esc-engine/SerialTransport.js";
import Msp from "./esc-engine/Msp.js";
import FourWay, { decodeDeviceInfo } from "./esc-engine/FourWay.js";
import BoardManager from "./esc-engine/BoardManager.js";
import {
  getFcHardwareProfile
} from "./esc-engine/FcHardwareProfiles.js";
import {
  diagnoseFC
} from "./esc-engine/FcDiagnostics.js";
(function () {
"use strict";

const $ = id => document.getElementById(id);

let ports = [];
let selectedPort = null;
let activePort = null;
let reader = null;
let writer = null;
let readTask = null;
let pending = null;
let rxBuffer = [];
let escTransport = null;
let msp = null;
let fourWay = null;
let escScan = null;

/* FOUR KIT MANAGER */

const boardManager = new BoardManager({
  maxBoards: 4
});

function updateKitCard(id, status, details = "") {
  const dot = $("kitDot" + id);
  const label = $("kitStatus" + id);
  const info = $("kitInfo" + id);
  const detect = $("kitDetect" + id);
  const disconnect = $("kitDisconnect" + id);

  const connected =
    status.includes("подключ") ||
    status.includes("обнаружен");

  if (label) label.textContent = status;
  if (info && details) info.textContent = details;

  if (dot) {
    dot.className = "dot " +
      (status.includes("ошибка") ? "bad" :
       connected ? "good" : "warn");
  }

  if (detect) detect.disabled = !connected;
  if (disconnect) disconnect.disabled = !connected;
}


boardManager.subscribe(event => {
  const id = event.boardId;

  if (event.type === "connecting") {
    updateKitCard(id, "Подключение...");
  }

  if (event.type === "connected") {
    updateKitCard(
      id,
      "FC подключён",
      "USB-порт назначен KIT " + id
    );
  }

  if (event.type === "disconnected") {
    updateKitCard(
      id,
      "Ожидание подключения",
      "USB-порт не назначен."
    );
  }

  if (event.type === "error") {
    updateKitCard(
      id,
      "Ошибка подключения",
      event.message || "Проверь USB."
    );
  }

  if (event.type === "fc-detected") {
    const fc = event.fc;

    updateKitCard(
      id,
      "FC обнаружен",
      "Плата: " + (fc.boardIdentifier || "не определена")
    );
  }
});

/* FOUR KIT BUTTONS */

for (let id = 1; id <= 4; id++) {
  const choose = $("kitChoose" + id);
  const detect = $("kitDetect" + id);
  const disconnect = $("kitDisconnect" + id);

  if (choose) {
    choose.addEventListener("click", async () => {
      if (!navigator.serial || !window.isSecureContext) {
        updateKitCard(
          id,
          "Ошибка подключения",
          "Нужен Chrome или Edge и HTTPS."
        );
        return;
      }

      choose.disabled = true;

      try {
        const port = await navigator.serial.requestPort();

        await boardManager.connect(id, port, 115200);

        updateKitCard(
          id,
          "FC подключён",
          "KIT " + id + " · USB-соединение активно."
        );

        log("KIT " + id + ": USB-подключение установлено.");
      } catch (error) {
        updateKitCard(id, "Ошибка подключения", error.message);
        log("KIT " + id + ": " + error.message);
      } finally {
        choose.disabled = false;
      }
    });
  }

  if (detect) {
    detect.addEventListener("click", async () => {
      detect.disabled = true;

      try {
        const fc = await boardManager.identifyFC(id);

        updateKitCard(
          id,
          "FC обнаружен",
          "KIT " + id +
          " · FC: " + fc.variant +
          " · Firmware: " + fc.version +
          " · Board ID: " + (fc.boardIdentifier || "не определён") +
          " · HW Rev: " + (fc.boardVersion ?? "неизвестна")
        );

        const boardId = fc.boardIdentifier || "не определён";
        const revision = fc.boardVersion ?? "неизвестна";

        const hardwareProfile = getFcHardwareProfile({
  ...fc,
  ...fc.identity,
  boardIdentifier: fc.boardIdentifier,
  boardVersion: fc.boardVersion,
  mcu: fc.mcuFamily || fc.identity?.mcuFamily
});
const diagnostic = diagnoseFC(fc, hardwareProfile);
        const modelEl = $("fcBoardModel" + id);
        const boardEl = $("fcBoardIdentifier" + id);
        const revisionEl = $("fcBoardRevision" + id);
        const profileEl = $("fcProfileStatus" + id);
        const sensorsEl = $("fcExpectedSensors" + id);
        const reportEl = $("fcHardwareReport" + id);
        const permissionEl = $("fcFlashPermission" + id);

        if (modelEl) {
          modelEl.textContent = hardwareProfile
            ? hardwareProfile.name || "Модель подтверждена"
            : "Модель не подтверждена";
        }

        if (boardEl) {
          boardEl.textContent = boardId;
        }

        if (revisionEl) {
          revisionEl.textContent = revision;
        }

        if (profileEl) {
          profileEl.textContent = hardwareProfile
            ? "Проверенный профиль найден"
            : "Профиль не найден";
        }

        if (sensorsEl) {
          sensorsEl.textContent = hardwareProfile
            ? (hardwareProfile.expectedSensors || []).join(", ")
            : "Нет проверенного профиля этой модели FC.";
        }

        if (reportEl) {
  const diagnosticLines = [
    ...diagnostic.errors,
    ...diagnostic.checks.map(check =>
      check.sensor + ": " + check.message
    )
  ];

  reportEl.textContent = diagnosticLines.join(" · ");
}

if (permissionEl) {
  permissionEl.textContent = diagnostic.canFlash
    ? "ДОПУСК К ПРОШИВКЕ ПОДТВЕРЖДЁН"
    : "ПРОШИВКА ЗАБЛОКИРОВАНА: " +
      diagnostic.errors.join(" ");
}

        log("KIT " + id + ": FC обнаружен. Начинаю проверку ESC через тот же USB-порт.");

try {
  const esc = await boardManager.detectESC(id);

  const escLines = esc.escs.map(item => {
    if (!item.detected) {
      return "M" + (item.motor + 1) + ": нет ответа";
    }

    const decoded = item.decodedInfo;

    return decoded
      ? "M" + (item.motor + 1) +
        ": " + decoded.mcuFamily +
        " · Device ID " + decoded.deviceId
      : "M" + (item.motor + 1) + ": отвечает, MCU не определён";
  });

  const escSummary =
    "ESC: " + esc.detected + " из " + esc.total +
    " · " + escLines.join(" | ");

  updateKitCard(
    id,
    esc.detected > 0
      ? "FC обнаружен · ESC проверены"
      : "FC обнаружен · ESC не найдены",
    "FC: " + (fc.boardIdentifier || "не определён") +
    " · MCU FC: " + (fc.identity?.mcuFamily || "не определён") +
    " · " + escSummary
  );

  log("KIT " + id + ": ESC обнаружено " +
    esc.detected + " из " + esc.total + ".");

} catch (escError) {
  updateKitCard(
    id,
    "FC обнаружен · ошибка ESC",
    "FC: " + (fc.boardIdentifier || "не определён") +
    " · ESC: " + escError.message
  );

  log("KIT " + id + ": ошибка обнаружения ESC: " +
    escError.message);
}

      } catch (error) {
        updateKitCard(
          id,
          "Ошибка проверки",
          error.message
        );

        log("KIT " + id + ": " + error.message);

      } finally {
        detect.disabled = false;
      }
    });
  }

  if (disconnect) {
    disconnect.addEventListener("click", async () => {
      disconnect.disabled = true;

      try {
        await boardManager.disconnect(id);
        log("KIT " + id + ": отключён.");
      } catch (error) {
        updateKitCard(
          id,
          "Ошибка отключения",
          error.message
        );
      }
    });
  }
}

const firmwareFiles = { fc: null, esc: null };

function log(text) {
  const el = $("log");
  if (!el) return;
  el.textContent += "\n[" + new Date().toLocaleTimeString() + "] " + text;
}

function message(target, text, type) {
  const el = $(target);
  if (!el) return;
  el.className = type || "";
  el.textContent = text;
}

function hex(value) {
  return "0x" + value.toString(16).padStart(4, "0").toUpperCase();
}

/* MODULE CARDS */

document.querySelectorAll(".card").forEach(card => {
  card.addEventListener("click", () => {
    if ($("cardInfo")) {
      $("cardInfo").textContent = card.dataset.info || "";
    }
  });
});

/* BROWSER CHECK */

const hasSerial = !!navigator.serial;
const secure = window.isSecureContext;

if ($("serialDot")) {
  $("serialDot").className = "dot " + (hasSerial ? "good" : "bad");
}

if ($("serialStatus")) {
  $("serialStatus").textContent = hasSerial
    ? "Web Serial доступен"
    : "Web Serial недоступен";
}

if ($("secureDot")) {
  $("secureDot").className = "dot " + (secure ? "good" : "bad");
}

if ($("secureStatus")) {
  $("secureStatus").textContent = secure
    ? "HTTPS / Secure Context"
    : "Нет защищённого контекста";
}

if ($("browserAdvice")) {
  $("browserAdvice").textContent = hasSerial && secure
    ? "Браузер поддерживает Web Serial. Можно подключать устройство."
    : "Для физического подключения используй Chrome или Edge на ПК.";
}

/* USB DEVICE MANAGER */

function portInfo(port) {
  try {
    return port.getInfo ? port.getInfo() : {};
  } catch (e) {
    return {};
  }
}

function renderPorts() {
  const select = $("portSelect");
  if (!select) return;

  select.innerHTML = "";

  if (!ports.length) {
    select.add(new Option("Сначала выбери порт", ""));
    selectedPort = null;

    if ($("deviceInfo")) {
      $("deviceInfo").textContent = "Нет выбранных устройств.";
    }

    if ($("detectBtn")) $("detectBtn").disabled = true;
    return;
  }

  ports.forEach((port, index) => {
    const info = portInfo(port);

    const label =
      "Порт " + (index + 1) +
      " · VID " + (info.usbVendorId == null ? "?" : hex(info.usbVendorId)) +
      " · PID " + (info.usbProductId == null ? "?" : hex(info.usbProductId));

    select.add(new Option(label, String(index)));
  });

  select.value = "0";
  selectedPort = ports[0];
  showSelected();
}

function showSelected() {
  const index = Number($("portSelect").value);
  selectedPort = Number.isInteger(index) ? ports[index] : null;

  if (!selectedPort) {
    if ($("deviceInfo")) {
      $("deviceInfo").textContent = "Устройство не выбрано.";
    }
    if ($("detectBtn")) $("detectBtn").disabled = true;
    return;
  }

  const info = portInfo(selectedPort);

  if ($("deviceInfo")) {
    $("deviceInfo").textContent =
      "VID: " + (info.usbVendorId == null ? "не сообщается" : hex(info.usbVendorId)) +
      " · PID: " + (info.usbProductId == null ? "не сообщается" : hex(info.usbProductId));
  }

  if ($("detectBtn")) {
    $("detectBtn").disabled = !!activePort;
  }
}

if ($("portSelect")) {
  $("portSelect").addEventListener("change", showSelected);
}

if ($("chooseBtn")) {
  $("chooseBtn").addEventListener("click", async () => {
    if (!hasSerial) {
      message(
        "connectionMessage",
        "Web Serial недоступен. Открой сайт в Chrome или Edge на ПК.",
        "error"
      );
      return;
    }

    if (!secure) {
      message(
        "connectionMessage",
        "Для Web Serial требуется HTTPS.",
        "error"
      );
      return;
    }

    try {
      const port = await navigator.serial.requestPort();

      if (!ports.includes(port)) ports.push(port);

      renderPorts();

      message(
        "connectionMessage",
        "Доступ к порту разрешён. Можно запускать проверку FC.",
        "success"
      );

      log("Пользователь выбрал последовательный порт.");
    } catch (error) {
      if (error.name === "NotFoundError") {
        log("Выбор порта отменён.");
      } else {
        message(
          "connectionMessage",
          "Ошибка выбора порта: " + error.message,
          "error"
        );
        log("Ошибка выбора порта: " + error.message);
      }
    }
  });
}

if ($("refreshBtn")) {
  $("refreshBtn").addEventListener("click", async () => {
    if (!hasSerial) return;

    try {
      ports = await navigator.serial.getPorts();
      renderPorts();
      log("Обновлён список разрешённых портов: " + ports.length);
    } catch (error) {
      message(
        "connectionMessage",
        "Не удалось обновить список: " + error.message,
        "error"
      );
    }
  });
}

if (hasSerial) {
  navigator.serial.addEventListener("connect", async () => {
    ports = await navigator.serial.getPorts();
    renderPorts();
    log("Обнаружено подключение USB-устройства.");
  });

  navigator.serial.addEventListener("disconnect", async () => {
    ports = await navigator.serial.getPorts();
    renderPorts();
    log("USB-устройство отключено.");
  });

  navigator.serial.getPorts().then(list => {
    ports = list;
    renderPorts();
  }).catch(error => {
    log("Не удалось получить список портов: " + error.message);
  });
}

/* LEGACY MSP HELPERS — пока оставлены для безопасного перехода */

function xor(bytes) {
  let result = 0;
  for (const value of bytes) result ^= value;
  return result;
}

function makeMspRequest(command, payload = []) {
  const body = [payload.length, command, ...payload];
  return new Uint8Array([36, 77, 60, ...body, xor(body)]);
}

function rejectPending(error) {
  if (!pending) return;

  clearTimeout(pending.timer);

  const current = pending;
  pending = null;
  current.reject(error);
}

function parseIncoming(chunk) {
  for (const byte of chunk) rxBuffer.push(byte);

  while (rxBuffer.length >= 6) {
    const start = rxBuffer.indexOf(36);

    if (start < 0) {
      rxBuffer = [];
      return;
    }

    if (start > 0) rxBuffer.splice(0, start);

    if (rxBuffer.length < 3) return;

    if (
      rxBuffer[1] !== 77 ||
      (rxBuffer[2] !== 62 && rxBuffer[2] !== 33)
    ) {
      rxBuffer.shift();
      continue;
    }

    if (rxBuffer.length < 6) return;

    const size = rxBuffer[3];
    const total = size + 6;

    if (rxBuffer.length < total) return;

    const frame = rxBuffer.slice(0, total);
    const direction = frame[2];
    const command = frame[4];
    const payload = frame.slice(5, 5 + size);
    const checksum = frame[5 + size];
    const calculated = xor(frame.slice(3, 5 + size));

    rxBuffer.splice(0, total);

    if (checksum !== calculated) {
      log("Получен MSP-кадр с неверной контрольной суммой.");
      continue;
    }

    if (!pending || pending.command !== command) continue;

    if (direction === 33) {
      rejectPending(
        new Error("Контроллер вернул MSP error для команды " + command)
      );
    } else {
      const current = pending;
      clearTimeout(current.timer);
      pending = null;
      current.resolve(new Uint8Array(payload));
    }
  }
}

function requestMsp(command, timeout = 1800) {
  if (!writer) {
    return Promise.reject(new Error("Порт не открыт."));
  }

  if (pending) {
    return Promise.reject(new Error("Предыдущий запрос ещё выполняется."));
  }

  return new Promise(async (resolve, reject) => {
    const timer = setTimeout(() => {
      if (pending && pending.command === command) {
        pending = null;
        reject(
          new Error(
            "Нет ответа на MSP-команду " + command +
            ". Проверь подключение и протокол."
          )
        );
      }
    }, timeout);

    pending = { command, resolve, reject, timer };

    try {
      await writer.write(makeMspRequest(command));
    } catch (error) {
      rejectPending(
        new Error("Не удалось отправить MSP-запрос: " + error.message)
      );
    }
  });
}

/* SHARED SERIAL READ LOOP */

async function readLoop() {
  try {
    while (activePort && reader) {
      const result = await reader.read();

      if (result.done) break;

      if (result.value && escTransport) {
        escTransport.onData(result.value);
      }
    }
  } catch (error) {
    log("Ошибка чтения порта: " + error.message);

    if (escTransport) {
      escTransport.close();
    }
  }
}

/* SENSOR DIAGNOSTICS */

function renderSensors(sensors, sensorError) {
  const output = $("sensorResult");
  if (!output) return;

  if (!sensors) {
    output.innerHTML =
      '<p class="error">Нет данных о датчиках: ' +
      escapeHtml(sensorError || "Неизвестная ошибка") +
      '</p>';
    return;
  }

  const items = [
    ["gyro", "Gyroscope", "Гироскоп"],
    ["acc", "Accelerometer", "Акселерометр"],
    ["baro", "Barometer", "Барометр"],
    ["mag", "Magnetometer", "Магнитометр"],
    ["gps", "GPS", "GPS"],
    ["rangefinder", "Rangefinder", "Дальномер"]
  ];

  output.innerHTML = items.map(item => {
    const detected = sensors[item[0]];

    return `
      <div class="row sensor-row">
        <span>
          <b>${item[2]}</b>
          <span class="muted small"> ${item[1]}</span>
        </span>
        <span class="status">
          <span class="dot ${detected ? "good" : "warn"}"></span>
          ${detected ? "Флаг обнаружен" : "Флаг не обнаружен"}
        </span>
      </div>
    `;
  }).join("");

  log("Обновлён результат диагностики датчиков.");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

/* BETAFIGHT IDENTIFICATION — NEW MSP QUEUE */

async function identifyBetaflight() {
  if (!msp) {
    throw new Error("MSP-транспорт не инициализирован.");
  }

  const api = await msp.getApiVersion();

  if (!api || !api.apiVersion) {
    throw new Error("Некорректный ответ MSP_API_VERSION.");
  }

  const [apiMajor, apiMinor] = api.apiVersion.split(".").map(Number);

  const variant = await msp.getFcVariant();
  const variantName = variant && variant.flightControllerIdentifier;

  if (!variantName || variantName.length !== 4) {
    throw new Error("Некорректный ответ MSP_FC_VARIANT.");
  }

  const version = await msp.getFcVersion();
  const firmwareVersion = version && version.flightControllerVersion;

  if (!firmwareVersion) {
    throw new Error("Некорректный ответ MSP_FC_VERSION.");
  }

  let sensors = null;
  let sensorError = null;

  try {
    const status = await msp.getStatus();

    if (!status || typeof status.activeSensors !== "number") {
      throw new Error("Некорректный ответ MSP_STATUS.");
    }

    const flags = status.activeSensors;

    sensors = {
      acc: !!(flags & (1 << 0)),
      baro: !!(flags & (1 << 1)),
      mag: !!(flags & (1 << 2)),
      gps: !!(flags & (1 << 3)),
      rangefinder: !!(flags & (1 << 4)),
      gyro: !!(flags & (1 << 5))
    };
  } catch (error) {
    sensorError = error.message;
  }

  return {
    protocolVersion: api.mspProtocolVersion,
    apiMajor,
    apiMinor,
    variantName,
    firmwareVersion,
    sensors,
    sensorError
  };
}

/* FC DETECTION */

if ($("detectBtn")) {
  $("detectBtn").addEventListener("click", async () => {
    if (!selectedPort || activePort) return;

    $("detectBtn").disabled = true;

    if ($("chooseBtn")) $("chooseBtn").disabled = true;

    message(
      "detectResult",
      "Открываю порт и отправляю запросы чтения…",
      "note"
    );

    if ($("sensorResult")) {
      $("sensorResult").innerHTML =
        '<p class="muted">Выполняется диагностика…</p>';
    }

    if ($("fcState")) $("fcState").textContent = "проверка…";

    log("Начало проверки MSP.");

    try {
      await selectedPort.open({
        baudRate: 115200,
        dataBits: 8,
        stopBits: 1,
        parity: "none",
        flowControl: "none"
      });

      activePort = selectedPort;
      rxBuffer = [];

      reader = activePort.readable.getReader();
      writer = activePort.writable.getWriter();

      escTransport = new SerialTransport(() => writer);

      msp = new Msp((buffer, receive, timeout) =>
        escTransport.executeCommand(buffer, receive, timeout)
      );

      readTask = readLoop();

      const result = await identifyBetaflight();
      const isBetaflight = result.variantName === "BTFL";

      const details =
        "Семейство FC: " + result.variantName + "\n" +
        "Версия прошивки: " + result.firmwareVersion + "\n" +
        "MSP protocol: " + result.protocolVersion + "\n" +
        "API version: " + result.apiMajor + "." + result.apiMinor;

      message(
        "detectResult",
        (isBetaflight
          ? "Betaflight обнаружен.\n"
          : "Получен MSP-ответ, но Betaflight не подтверждён.\n") +
          details,
        isBetaflight ? "success" : "note"
      );

      if ($("fcState")) {
        $("fcState").textContent = isBetaflight
          ? "Betaflight обнаружен"
          : "MSP-устройство";
      }

      renderSensors(result.sensors, result.sensorError);

      log(
        "FC: " + result.variantName +
        ", firmware: " + result.firmwareVersion +
        ", API: " + result.apiMajor + "." + result.apiMinor
      );

      if ($("closeBtn")) $("closeBtn").disabled = false;
      if (isBetaflight && $("escDetectBtn")) {
        $("escDetectBtn").disabled = false;
      }
    } catch (error) {
      message(
        "detectResult",
        "Проверка не завершена: " + error.message,
        "error"
      );

      if ($("fcState")) $("fcState").textContent = "не определён";

      if ($("sensorResult")) {
        $("sensorResult").innerHTML =
          '<p class="error">Диагностика не выполнена.</p>';
      }

      log("Ошибка MSP: " + error.message);

      await closePort();

    } finally {
      if ($("chooseBtn")) $("chooseBtn").disabled = false;

      if ($("detectBtn")) {
        $("detectBtn").disabled = !selectedPort || !!activePort;
      }
    }
  });
}

/* CLOSE PORT */

/* ESC DETECTION */

if ($("escDetectBtn")) {
  $("escDetectBtn").addEventListener("click", async () => {
    if (!msp || !activePort || !escTransport) {
      message("escResult", "Сначала подключи и определи FC.", "error");
      return;
    }

    const button = $("escDetectBtn");
    button.disabled = true;
    if ($("escExitBtn")) $("escExitBtn").disabled = true;
    if ($("escMemoryReadBtn")) {
      $("escMemoryReadBtn").disabled = true;
    }

    if ($("escMemoryResult")) {
      $("escMemoryResult").textContent =
        "Повторное обнаружение ESC...";
    }
    message("escResult", "Переключаю FC в режим 4-Way...", "note");

    try {
      const result = await msp.set4WayIf();
      const count = Number(result?.connectedESCs);

      if (!Number.isInteger(count) || count < 0 || count > 8) {
        throw new Error("Некорректное количество ESC.");
      }

      if (count === 0) {
        if ($("escMemoryReadBtn")) {
          $("escMemoryReadBtn").disabled = true;
        }

        if ($("escMemoryResult")) {
          $("escMemoryResult").textContent =
            "ESC не обнаружены. Чтение памяти недоступно.";
        }
        if ($("escState")) $("escState").textContent = "не обнаружены";
        message("escResult", "FC не обнаружил ESC.", "note");
        return;
      }

      fourWay = new FourWay((buffer, receive, timeout) =>
        escTransport.executeCommand(buffer, receive, timeout)
      );

      const info = await fourWay.initializeInterface();

      message(
        "escResult",
        "Интерфейс отвечает. Проверяю " + count + " каналов ESC...",
        "note"
      );

      const scan = await fourWay.scanEscs(count);

      const lines = [
        "Интерфейс: " + info.interfaceName,
        "Протокол: " + info.protocolVersion,
        "Версия: " + info.interfaceVersion.join("."),
        "Каналов: " + scan.total,
        "Отвечают: " + scan.detected,
        "Ошибок: " + scan.failed,
        "",
        ...scan.escs.map(item => {
          if (!item.detected) {
            return "M" + item.motor + ": нет ответа — " + item.error;
          }

          let decoded;

          try {
            decoded = decodeDeviceInfo(item.deviceInfo);
          } catch (error) {
            return "M" + item.motor + ": ошибка DeviceInfo — " + error.message;
          }

          return [
            "M" + item.motor + ": отвечает",
            "  MCU: " + decoded.mcuFamily,
            "  Семейство: " + decoded.controllerFamily,
            "  Device ID: " + decoded.deviceId,
            "  Режим интерфейса: " + decoded.interfaceModeName +
              " (" + decoded.interfaceMode + ")",
            "  Raw: " + decoded.raw
          ].join("\n");
        })
      ];

      if ($("escState")) {
        $("escState").textContent =
          scan.detected + " из " + scan.total + " отвечают";
      }

      message(
        "escResult",
        lines.join("\n"),
        scan.detected > 0 ? "success" : "error"
      );

      if ($("escExitBtn")) {
        $("escExitBtn").disabled = false;
      }

      if ($("escMemoryReadBtn")) {
        $("escMemoryReadBtn").disabled = scan.detected === 0;
      }

      log("Проверка ESC завершена: " + scan.detected + "/" + scan.total);

    } catch (error) {
      message(
        "escResult",
        "Ошибка 4-Way: " + error.message +
        "\nНе отключай питание FC.",
        "error"
      );

      if ($("escState")) $("escState").textContent = "ошибка 4-Way";
      if ($("escMemoryReadBtn")) {
        $("escMemoryReadBtn").disabled = true;
      }

      if ($("escMemoryResult")) {
        $("escMemoryResult").textContent =
          "Обнаружение ESC завершилось ошибкой.";
      }

      log("Ошибка 4-Way: " + error.message);

      if (fourWay && $("escExitBtn")) {
        $("escExitBtn").disabled = false;
      }

    } finally {
      button.disabled = false;
    }
  });
}

/* ESC EXIT */

if ($("escExitBtn")) {
  $("escExitBtn").addEventListener("click", async () => {
    const button = $("escExitBtn");

    if (!fourWay || !activePort || !escTransport) {
      message(
        "escResult",
        "Нет активного соединения 4-Way.",
        "error"
      );
      return;
    }

    button.disabled = true;

    message(
      "escResult",
      "Выполняю штатный выход из режима 4-Way...",
      "note"
    );

    try {
      await fourWay.exitInterface();

      fourWay = null;
      if ($("escMemoryReadBtn")) {
        $("escMemoryReadBtn").disabled = true;
      }

      if ($("escMemoryResult")) {
        $("escMemoryResult").textContent = "Ожидание подключения ESC.";
      }
      if ($("escState")) {
        $("escState").textContent = "режим 4-Way завершён";
      }

      message(
        "escResult",
        "Команда выхода из 4-Way отправлена. Для повторной работы с FC выполни переподключение.",
        "success"
      );

      log("Отправлена команда FOUR_WAY_INTERFACE_EXIT.");

    } catch (error) {
      message(
        "escResult",
        "Не удалось подтвердить выход из 4-Way: " + error.message,
        "error"
      );

      log("Ошибка выхода из 4-Way: " + error.message);

      button.disabled = false;
    }
  });
}

/* ESC MEMORY READ */

if ($("escMemoryReadBtn")) {
  $("escMemoryReadBtn").addEventListener("click", async () => {
    const button = $("escMemoryReadBtn");
    const output = $("escMemoryResult");

    if (!fourWay || !activePort || !escTransport) {
      output.textContent = "Сначала подключи FC и выполни обнаружение ESC.";
      return;
    }

    const motor = Number($("escMemoryMotor").value);
    const type = $("escMemoryType").value;
    const addressText = $("escMemoryAddress").value.trim();
    const length = Number($("escMemoryLength").value);

    if (
      !Number.isInteger(motor) || motor < 0 || motor > 3 ||
      !/^[0-9a-fA-F]{1,4}$/.test(addressText) ||
      !Number.isInteger(length) || length < 1 || length > 4096 ||
      !["flash", "eeprom"].includes(type)
    ) {
      output.textContent = "Проверь канал, тип памяти, адрес и длину.";
      return;
    }

    const address = parseInt(addressText, 16);

    if (address + length > 0x10000) {
      output.textContent = "Диапазон выходит за пределы адресного пространства.";
      return;
    }

    button.disabled = true;
    output.textContent = "Подготовка выбранного ESC...";

    try {
      await fourWay.initialize(motor);

      output.textContent = "Чтение памяти...";

      const bytes = type === "flash"
        ? await fourWay.readFlashRange(address, length)
        : await fourWay.readEepromRange(address, length);

      const hex = bytes.map(byte =>
        byte.toString(16).toUpperCase().padStart(2, "0")
      ).join(" ");

      output.textContent =
        "ESC: M" + (motor + 1) +
        "\nПамять: " + type.toUpperCase() +
        "\nАдрес: 0x" + address.toString(16).toUpperCase().padStart(4, "0") +
        "\nПрочитано байт: " + bytes.length +
        "\n\n" + hex;

      log("Чтение " + type.toUpperCase() + " M" + (motor + 1) +
        ": " + bytes.length + " байт.");

    } catch (error) {
      output.textContent = "Ошибка чтения: " + error.message;
      log("Ошибка чтения памяти ESC: " + error.message);

    } finally {
      button.disabled = false;
    }
  });
}

/* CLOSE PORT */

async function closePort() {
  if (pending) {
    rejectPending(new Error("Соединение закрывается."));
  }

  const oldPort = activePort;
  if (!oldPort) return;

  activePort = null;

  if (escTransport) {
    escTransport.close();
    escTransport = null;
  }

  fourWay = null;
  if ($("escMemoryReadBtn")) {
    $("escMemoryReadBtn").disabled = true;
  }
  if ($("escMemoryResult")) {
    $("escMemoryResult").textContent =
      "Соединение с FC закрыто.";
  }
  msp = null;

  try {
    if (reader) await reader.cancel();
  } catch (e) {}

  try {
    if (readTask) await readTask;
  } catch (e) {}

  try {
    if (reader) reader.releaseLock();
  } catch (e) {}

  try {
    if (writer) writer.releaseLock();
  } catch (e) {}

  reader = null;
  writer = null;
  readTask = null;

  try {
    await oldPort.close();
  } catch (error) {
    log("Закрытие порта: " + error.message);
  }

  if ($("closeBtn")) $("closeBtn").disabled = true;
  if ($("escDetectBtn")) $("escDetectBtn").disabled = true;
  if ($("escExitBtn")) $("escExitBtn").disabled = true;
  if ($("escState")) $("escState").textContent = "не проверен";

  message(
    "escResult",
    "Порт закрыт. Подключи FC для новой проверки.",
    "note"
  );

  if ($("detectBtn")) $("detectBtn").disabled = !selectedPort;
  if ($("chooseBtn")) $("chooseBtn").disabled = false;

  log("Последовательный порт закрыт.");
}

if ($("closeBtn")) {
  $("closeBtn").addEventListener("click", closePort);
}

/* FIRMWARE FILES */

async function inspectFirmware(file, type) {
  if (!file) throw new Error("Файл не выбран.");

  const allowed = type === "fc"
    ? [".hex", ".bin", ".dfu"]
    : [".hex", ".bin"];

  const extension = "." + file.name.split(".").pop().toLowerCase();

  if (!allowed.includes(extension)) {
    throw new Error("Неподдерживаемое расширение: " + extension);
  }

  if (file.size === 0 || file.size > 64 * 1024 * 1024) {
    throw new Error("Недопустимый размер файла. Максимум 64 MB.");
  }

  if (!crypto.subtle) {
    throw new Error("SHA-256 недоступен. Открой сайт через HTTPS.");
  }

  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buffer);

  const hash = Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");

  return {
    name: file.name,
    size: file.size,
    extension,
    hash
  };
}

function formatBytes(bytes) {
  return bytes < 1024 * 1024
    ? (bytes / 1024).toFixed(1) + " KB"
    : (bytes / (1024 * 1024)).toFixed(2) + " MB";
}

async function selectFirmware(type) {
  const input = $(type + "FirmwareFile");
  const output = $(type + "FirmwareInfo");

  if (!input || !output) return;

  const file = input.files[0];
  firmwareFiles[type] = null;

  if (!file) {
    output.textContent = "Файл не выбран.";
    return;
  }

  output.textContent = "Читаю файл и вычисляю SHA-256…";

  try {
    const info = await inspectFirmware(file, type);
    firmwareFiles[type] = info;

    output.textContent =
      "Имя: " + info.name +
      "\nРазмер: " + formatBytes(info.size) +
      "\nФормат: " + info.extension +
      "\nSHA-256: " + info.hash +
      "\nСтатус: файл прочитан, совместимость не подтверждена.";

    log(type.toUpperCase() + ": файл прочитан, SHA-256 вычислен.");

  } catch (error) {
    output.textContent = "Ошибка: " + error.message;
    log(type.toUpperCase() + ": " + error.message);
  }
}

if ($("fcFirmwareFile")) {
  $("fcFirmwareFile").addEventListener("change", () => selectFirmware("fc"));
}

if ($("escFirmwareFile")) {
  $("escFirmwareFile").addEventListener("change", () => selectFirmware("esc"));
}

if ($("checkFirmwareBtn")) {
  $("checkFirmwareBtn").addEventListener("click", () => {
    const fc = firmwareFiles.fc;
    const esc = firmwareFiles.esc;

    if (!fc || !esc) {
      message(
        "firmwareCheckResult",
        "Нужно выбрать и успешно прочитать оба файла: FC и ESC.",
        "error"
      );
      return;
    }

    message(
      "firmwareCheckResult",
      "Оба файла прочитаны. SHA-256 вычислен.\n" +
      "FC: " + fc.name + "\n" +
      "ESC: " + esc.name + "\n\n" +
      "Совместимость не подтверждена. Запись отключена.",
      "success"
    );

    log("Оба файла прошли предварительную проверку чтения.");
  });
}

/* MOCK MODE */

if ($("mockBtn")) {
  $("mockBtn").addEventListener("click", () => {
    log("[MOCK] Запущена симуляция.");
    log("[MOCK] Виртуальное FC обнаружено.");
    log("[MOCK] Виртуальное ESC обнаружено.");
    log("[MOCK] Проверка двух каналов симулирована.");
    log("[MOCK] Физические устройства не изменялись.");
  });
}

if ($("clearBtn")) {
  $("clearBtn").addEventListener("click", () => {
    if ($("log")) {
      $("log").textContent = "[SYSTEM] Журнал очищен.";
    }
  });
}

/* INDIVIDUAL ESC MOTOR SETTINGS */

const motorSelects = [
  $("motor1"),
  $("motor2"),
  $("motor3"),
  $("motor4")
];

function updateMotorSummary() {
  const summary = $("motorSummary");
  if (!summary) return;

  summary.textContent = motorSelects
    .map((motor, index) =>
      "M" + (index + 1) + ": " + motor.value + " кГц"
    )
    .join(" · ") +
    ". Выбор сохранён только в интерфейсе. Прошивка пока отключена.";
}

motorSelects.forEach(motor => {
  if (motor) {
    motor.addEventListener("change", updateMotorSummary);
  }
});

if ($("all24")) {
  $("all24").addEventListener("click", () => {
    motorSelects.forEach(motor => {
      if (motor) motor.value = "24";
    });
    updateMotorSummary();
  });
}

if ($("all48")) {
  $("all48").addEventListener("click", () => {
    motorSelects.forEach(motor => {
      if (motor) motor.value = "48";
    });
    updateMotorSummary();
  });
}

updateMotorSummary();

/* PAGE EXIT */

window.addEventListener("beforeunload", () => {
  if (activePort) {
    try {
      activePort.close();
    } catch (e) {}
  }
});

log("Модуль FPV Dual Flasher загружен.");

})();
