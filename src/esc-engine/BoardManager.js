
  async detectESC(id) {
    const board = this.requireConnected(id);

    board.esc = {
      interfaceReady: false,
      scanning: true,
      total: MAX_ESC_CHANNELS,
      detected: 0,
      failed: 0,
      escs: [],
      interface: null,
      error: null
    };

    this.emit("esc-scan-started", board, {
      esc: board.esc
    });

    try {
      await board.msp.set4WayIf();

      const interfaceResult =
        await board.fourWay.initializeInterface();

      board.esc.interfaceReady = true;
      board.esc.interface = interfaceResult;

      this.emit("esc-interface-ready", board, {
        esc: board.esc
      });

      const scan = await board.fourWay.scanEscs(
        MAX_ESC_CHANNELS
      );

      board.esc.scanning = false;
      board.esc.total = scan.total;
      board.esc.detected = scan.detected;
      board.esc.failed = scan.failed;

      board.esc.escs = scan.escs.map(item => {
        let decodedInfo = null;

        if (
          item.detected &&
          Array.isArray(item.deviceInfo)
        ) {
          try {
            decodedInfo = decodeDeviceInfo(
              item.deviceInfo
            );
          } catch (_) {
            decodedInfo = null;
          }
        }

        return {
          index: item.index,
          motor: item.motor,
          detected: item.detected,
          deviceInfo: item.deviceInfo,
          decodedInfo,
          identity: decodedInfo
            ? {
                deviceId: decodedInfo.deviceId,
                mcuFamily: decodedInfo.mcuFamily,
                controllerFamily:
                  decodedInfo.controllerFamily,
                interfaceMode: decodedInfo.interfaceMode,
                interfaceModeName:
                  decodedInfo.interfaceModeName
              }
            : null,
          error: item.error
        };
      });

      this.emit("esc-scan-completed", board, {
        esc: board.esc
      });

      return board.esc;
    } catch (error) {
      board.esc.scanning = false;
      board.esc.error = error.message;

      this.emit("esc-scan-error", board, {
        message: error.message,
        esc: board.esc
      });

      throw error;
    }
  }

