
"use strict";

/*
 * Verified FC hardware profiles.
 *
 * Профиль допускается только при точном совпадении:
 * 1. Board ID
 * 2. Аппаратной ревизии
 *
 * Неизвестные модели и ревизии блокируют прошивку.
 * MSP-флаги не считаются доказательством
 * физической исправности датчиков.
 */

const FC_HARDWARE_PROFILES = [];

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

  return FC_HARDWARE_PROFILES.find(profile => {
    return (
      normalizeBoardIdentifier(profile.boardIdentifier) ===
        identifier &&
      normalizeBoardVersion(profile.boardVersion) ===
        revision
    );
  }) || null;
}

export function listFcHardwareProfiles() {
  return FC_HARDWARE_PROFILES.map(profile => ({
    ...profile,
    expectedSensors: Array.isArray(profile.expectedSensors)
      ? [...profile.expectedSensors]
      : []
  }));
}
