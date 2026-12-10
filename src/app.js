
async function identifyBetaflight() {
  const api = await requestMsp(1);
  if (api.length < 3) {
    throw new Error("Некорректный ответ MSP_API_VERSION.");
  }

  const protocolVersion = api[0];
  const apiMajor = api[1];
  const apiMinor = api[2];

  const variant = await requestMsp(2);
  if (variant.length !== 4) {
    throw new Error("Некорректный ответ MSP_FC_VARIANT.");
  }

  const variantName = String.fromCharCode(...variant);

  const version = await requestMsp(3);
  if (version.length < 3) {
    throw new Error("Некорректный ответ MSP_FC_VERSION.");
  }

  const firmwareVersion =
    version[0] + "." + version[1] + "." + version[2];

  let sensors = null;
  let sensorError = null;

  try {
    const status = await requestMsp(101);

    if (status.length < 6) {
      throw new Error("Короткий ответ MSP_STATUS.");
    }

    const flags = status[4] | (status[5] << 8);

    sensors = {
      acc: !!(flags & (1 << 0)),
      baro: !!(flags & (1 << 1)),
      mag: !!(flags & (1 << 2)),
      gps: !!(flags & (1 << 3)),
      sonar: !!(flags & (1 << 4)),
      gyro: !!(flags & (1 << 5))
    };
  } catch (error) {
    sensorError = error.message;
  }

  return {
    protocolVersion,
    apiMajor,
    apiMinor,
    variantName,
    firmwareVersion,
    sensors,
    sensorError
  };
}
