
"use strict";

/*
 * FC diagnostics.
 * MSP activity flags are not proof of physical sensor health.
 * Unknown hardware profiles always block flashing.
 */

export function diagnoseFC(fc, profile) {
  const checks = [];
  const errors = [];

  if (!fc) {
    return {
      status: "blocked",
      canFlash: false,
      checks,
      errors: ["Данные FC отсутствуют."]
    };
  }

  if (!fc.identified || !fc.boardIdentifier) {
    errors.push("Не удалось достоверно определить Board ID.");
  }

  if (!profile) {
    errors.push("Нет подтверждённого аппаратного профиля FC.");
  }

  if (fc.sensorQueryErrors?.length) {
    errors.push(
      "Не все запросы датчиков выполнены: " +
      fc.sensorQueryErrors.join("; ")
    );
  }

  if (!fc.sensorConfig && !fc.activeSensorConfig) {
    errors.push("Контроллер не предоставил конфигурацию датчиков.");
  }

  if (profile) {
    const expected = Array.isArray(profile.expectedSensors)
      ? profile.expectedSensors
      : [];

    if (!expected.length) {
      errors.push("В аппаратном профиле не указаны ожидаемые датчики.");
    }

    const reported = fc.activeSensorConfig?.detectedSensors || {};

    for (const sensor of expected) {
      const value = reported[sensor];

      checks.push({
        sensor,
        status: value === undefined || value === null
          ? "unknown"
          : "reported",
        message: value === undefined || value === null
          ? "Нет достоверных данных MSP."
          : "Датчик сообщён контроллером."
      });
    }
  }

  errors.push(
    "Физическая исправность датчиков не подтверждена."
  );

  return {
    status: "blocked",
    canFlash: false,
    checks,
    errors
  };
}
