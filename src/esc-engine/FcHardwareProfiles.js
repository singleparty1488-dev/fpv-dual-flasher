
"use strict";

/*
 * Общая политика аппаратной диагностики FPV Dual Flasher.
 * Один профиль требований используется KIT 1–4.
 *
 * Точные Board ID и ревизии будут добавлены
 * после получения данных реального FC.
 */

const COMMON_FC_PROFILE = {
  profileId: "FPV_COMMON_FC",

  name: "Общий профиль FPV",

  expectedSensors: [
    "gyro",
    "accelerometer",
    "barometer"
  ],

  requiredSensors: [
    "gyro",
    "accelerometer",
    "barometer"
  ],

  requireBoardRevision: true,
  requireSensorVerification: true,

  allowUnknownBoard: false,
  allowMissingSensors: false
};

export function normalizeBoardIdentifier(value) {
  return String(value || "")
    .trim()
    .toUpperCase();
}

function normalizeBoardVersion(value) {
  if (
    value === null ||
    value === undefined ||
    String(value).trim() === ""
  ) {
    return null;
  }

  const version = Number(value);

  return Number.isFinite(version) ? version : null;
}

/*
 * Пока точные идентификаторы плат не подтверждены,
 * функция намеренно не разрешает подбор профиля.
 */
export function getFcHardwareProfile(
  boardIdentifier,
  boardVersion
) {
  const identifier =
    normalizeBoardIdentifier(boardIdentifier);

  const revision =
    normalizeBoardVersion(boardVersion);

  if (!identifier || revision === null) {
    return null;
  }

  return null;
}

export function getCommonFcRequirements() {
  return {
    ...COMMON_FC_PROFILE,
    expectedSensors: [
      ...COMMON_FC_PROFILE.expectedSensors
    ],
    requiredSensors: [
      ...COMMON_FC_PROFILE.requiredSensors
    ]
  };
}

export function listFcHardwareProfiles() {
  return [
    getCommonFcRequirements()
  ];
}
