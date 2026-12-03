/**
 * A successful ESP-IDF build must not show a red ✕ and an error count.
 *
 * CMake prints its warnings to stderr as a BLOCK: the "CMake Warning at ..."
 * header, the indented message under it, "Call Stack (most recent call
 * first):" and its frames. The console's stderr pass defaulted every line to
 * 'error' and only downgraded lines containing "warning:", which the block
 * header does not contain - so IDF's component_validation warnings (a normal,
 * successful build) showed as 122 errors (2026-12-03).
 */
import { describe, expect, it } from 'vitest';
import { compileErrorCount, parseCompileResult } from '../utils/compilationLogger';
import type { CompileResult } from '../services/compilation';

const CMAKE_WARNING_BLOCK = [
  'CMake Warning at /opt/esp-idf/tools/cmake/component_validation.cmake:13 (message):',
  '  Private include directory',
  '  /opt/esp-idf/components/wpa_supplicant/src/utils/../include belongs to',
  '  component esp_wifi but is being used by component wpa_supplicant',
  '',
  '',
  'Call Stack (most recent call first):',
  '  /opt/esp-idf/components/wpa_supplicant/CMakeLists.txt:29 (include_directories)',
].join('\n');

function result(overrides: Partial<CompileResult>): CompileResult {
  return { success: true, stdout: '', stderr: '', ...overrides } as CompileResult;
}

describe('console severity for an IDF build', () => {
  it('counts a CMake warning block as warnings, not errors', () => {
    const logs = parseCompileResult(
      result({ success: true, stderr: CMAKE_WARNING_BLOCK }),
      'ESP32-S3-CAM',
    );
    expect(compileErrorCount(logs)).toBe(0);
    const warnings = logs.filter((l) => l.type === 'warning');
    expect(warnings.length).toBeGreaterThanOrEqual(4);
    expect(warnings.map((w) => w.message).join('\n')).toContain('Call Stack');
  });

  it('still reports a real compiler error on stderr', () => {
    const logs = parseCompileResult(
      result({
        success: false,
        stderr: '/app/main.c:12:5: error: expected ; before } token',
      }),
      'ESP32-S3-CAM',
    );
    expect(compileErrorCount(logs)).toBeGreaterThanOrEqual(1);
  });

  it('still reports a CMake Error block as an error', () => {
    const logs = parseCompileResult(
      result({
        success: false,
        stderr: [
          'CMake Error at CMakeLists.txt:3 (message):',
          '  Component fetch failed',
          '',
          'Call Stack (most recent call first):',
          '  /opt/esp-idf/tools/cmake/build.cmake:1 (include)',
        ].join('\n'),
      }),
      'ESP32-S3-CAM',
    );
    expect(compileErrorCount(logs)).toBeGreaterThanOrEqual(1);
  });

  it('ends the block at the first non-indented line', () => {
    const logs = parseCompileResult(
      result({
        success: true,
        stderr: [CMAKE_WARNING_BLOCK, '/app/foo.c:9:3: warning: unused variable x'].join('\n'),
      }),
      'ESP32-S3-CAM',
    );
    expect(compileErrorCount(logs)).toBe(0);
    expect(logs.some((l) => l.type === 'warning' && l.message.includes('unused variable'))).toBe(
      true,
    );
  });
});
