"use strict";

/*
 * Verified FC hardware profiles.
 *
 * Добавляем сюда только модели с подтверждёнными
 * Board ID, аппаратной ревизией и комплектацией.
 *
 * Неизвестные платы не получают профиль автоматически.
 */

const FC_HARDWARE_PROFILES = [];

export function normalizeBoardIdentifier(value) {
  return String(value || "")
    .trim()
    .toUpperCase();
}

export function getFcHardwareProfile(boardIdentifier, boardVersion) {
  const identifier = normalizeBoardIdentifier(boardIdentifier);

  if (!identifier) {
    return null;
  }

  const revision =
    boardVersion === null || boardVersion === undefined
      ? null
      : Number(boardVersion);

  return FC_HARDWARE_PROFILES.find(profile => {
    if (
      normalizeBoardIdentifier(profile.boardIdentifier) !== identifier
    ) {
      return false;
    }

    if (profile.boardVersion === null) {
      return true;
    }

    return revision !== null &&
      profile.boardVersion === revision;
  }) || null;
}

export function listFcHardwareProfiles() {
  return [...FC_HARDWARE_PROFILES];
}