
const MCU_DATABASE = [
  {
    family: "STM32F405",
    manufacturer: "STMicroelectronics",
    aliases: ["STM32F405", "STM32F40X", "F405"]
  },
  {
    family: "STM32F722",
    manufacturer: "STMicroelectronics",
    aliases: ["STM32F722", "F722"]
  },
  {
    family: "STM32F745",
    manufacturer: "STMicroelectronics",
    aliases: ["STM32F745", "F745"]
  },
  {
    family: "STM32H743",
    manufacturer: "STMicroelectronics",
    aliases: ["STM32H743", "H743"]
  },
  {
    family: "AT32F435",
    manufacturer: "Artery",
    aliases: ["AT32F435", "AT32F43X", "F435"]
  },
  {
    family: "AT32F437",
    manufacturer: "Artery",
    aliases: ["AT32F437", "AT32F43X", "F437"]
  },
  {
    family: "AT32F403",
    manufacturer: "Artery",
    aliases: ["AT32F403", "AT32F40X"]
  }
];

export function normalizeHardwareText(value) {
  if (value === null || value === undefined) return "";

  return String(value)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, "");
}

export function normalizeBoardIdentifier(value) {
  return normalizeHardwareText(value).slice(0, 32);
}

export function detectMcuFromText(...values) {
  const text = values
    .map(normalizeHardwareText)
    .filter(Boolean)
    .join(" ");

  if (!text) return null;

  for (const entry of MCU_DATABASE) {
    if (entry.aliases.some(alias => text.includes(alias))) {
      return {
        family: entry.family,
        manufacturer: entry.manufacturer,
        confidence: "text_match"
      };
    }
  }

  return {
    family: "UNKNOWN",
    manufacturer: "UNKNOWN",
    confidence: "unknown"
  };
}

export function getFcHardwareProfile(info = {}) {
  const boardIdentifier = normalizeBoardIdentifier(
    info.boardIdentifier ??
    info.boardId ??
    info.board_id ??
    ""
  );

  const mcu = detectMcuFromText(
    info.mcu,
    info.mcuType,
    info.chip,
    info.processor,
    info.bootloader,
    info.buildInfo
  );

  return {
    boardIdentifier,
    boardVersion: Number(
      info.boardVersion ??
      info.boardRevision ??
      info.hardwareRevision ??
      0
    ),
    manufacturer: info.manufacturer || mcu?.manufacturer || "UNKNOWN",
    mcuFamily: mcu?.family || "UNKNOWN",
    detected: Boolean(boardIdentifier || mcu?.family !== "UNKNOWN"),
    confidence: mcu?.confidence || "unknown",
    supported: false,
    capabilities: {
      msp: true,
      bootloader: false,
      escPassthrough: false,
      firmwareFlash: false
    }
  };
}

export function buildFcHardwareIdentity(info = {}) {
  const profile = getFcHardwareProfile(info);

  return {
    ...profile,
    model: info.model || info.boardName || "UNKNOWN",
    apiVersion: info.apiVersion || info.api || null,
    firmwareVariant: info.variant || null,
    firmwareVersion: info.version || null,
    usbVendorId: info.usbVendorId || null,
    usbProductId: info.usbProductId || null,
    hardwareRevision: info.hardwareRevision || null,
    mcuId: info.mcuId || null,
    raw: { ...info }
  };
}

export function isKnownMcu(info = {}) {
  const mcu = detectMcuFromText(
    info.mcu,
    info.mcuType,
    info.chip,
    info.processor,
    info.bootloader
  );

  return Boolean(mcu && mcu.family !== "UNKNOWN");
}

export function getSupportedMcuFamilies() {
  return [...new Set(MCU_DATABASE.map(item => item.family))];
}

export default {
  normalizeHardwareText,
  normalizeBoardIdentifier,
  detectMcuFromText,
  getFcHardwareProfile,
  buildFcHardwareIdentity,
  isKnownMcu,
  getSupportedMcuFamilies
};
