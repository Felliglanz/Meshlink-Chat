'use strict';
// Protokoll im Speicher (☰ → Werkzeuge → Protokoll): fängt die Konsole ab, schwärzt Geheimnisse.
const util = require('node:util');

// ---------------------------------------------------------------- Protokoll (☰ → Werkzeuge → Protokoll)
// Die letzten 600 Zeilen der Konsole nur im Speicher, damit man sie aus der App heraus lesen und weitergeben kann.
// Geheimnisse werden vorher geschwärzt: API-Token, Bearer-Header, 16-Byte-Schlüssel (32 Hex), Passwörter in key=value.
const LOG_MAX = 600;
const logBuf = [];
const BOOT_AT = Date.now();
const redactLog = (t) => t
  .replace(/mm_v\d+_[A-Za-z0-9_-]+/g, 'mm_***')
  .replace(/(Bearer\s+)\S+/gi, '$1***')
  .replace(/\b[0-9a-f]{32}\b/gi, '***')
  .replace(/((?:password|passwd|secret|token|psk|key)\s*[=:]\s*)("?)[^\s",}]+/gi, '$1$2***');
for (const level of ['log', 'warn', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => {
    orig(...args);
    try {
      const text = redactLog(util.format(...args)).slice(0, 800);
      logBuf.push({ t: Date.now(), level: level === 'log' ? 'info' : level, text });
      if (logBuf.length > LOG_MAX) logBuf.splice(0, logBuf.length - LOG_MAX);
    } catch { /* Protokoll darf nie stören */ }
  };
}

module.exports = { LOG_MAX, logBuf, BOOT_AT, redactLog };
