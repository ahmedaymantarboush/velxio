# ESP32 debugger (QEMU boards)

The Debug button in the editor toolbar opens a panel for ESP32 and ESP32-S3
boards run by the QEMU backend. It talks to the guest's gdb stub through the
backend's `/api/simulation/esp32-debug/{id}` websocket. The panel gives you:

- Continue, Step (one instruction) and Pause, on CPU0 or CPU1.
- Breakpoints by function name (or `0x` address). Symbols come from the ELF.
- A call stack, named registers (changed ones highlighted), and a memory hexdump.
- Watches: stop the guest when it writes, reads or touches a global variable.
  The stop lands just before the access; Step then executes that instruction.

Not there yet: file:line breakpoints, local variables, snapshot and restore.

## First ten minutes

1. **Dismiss the first-run dialogs.** A fresh browser shows "Start a new
   project" and "What's new" over the editor. Close them (Cancel, Got it).
2. **Upload the build as separate files, with the ELF.** In the board's
   *Board Options > Firmware* tab, pick the files `idf.py build` writes:
   `bootloader.bin`, `partition-table.bin` and the app `.bin`, plus the
   `.elf` (that is where the symbols come from; the panel then says
   "N functions (from the uploaded ELF)"). A single merged `.flash.bin`
   fails the merge with "No partition table at 0x8000", so split it or upload
   the parts. Press *Merge and upload*.
3. **Press Debug, then Enable debugging, then Run.** The board restarts halted
   at reset.
4. **Set your breakpoints and watches before you press Connect.** Connect
   continues into the firmware straight away. A breakpoint added while the
   guest is running only joins the list and arms at the next stop, so Pause
   first if you forgot.
5. **Connect.** The guest runs until a breakpoint or watch stops it. Disconnect
   and Connect again at any time; the guest stays stopped where it was.

## When it does nothing

The backend must be running the libqemu build. The Docker image sets
`QEMU_ESP32_LIB`; if you run the backend yourself, set it to the path of
`libqemu-xtensa.so`. Without it, `start_esp32` falls back to a plain QEMU
process that has no debug stub. The backend log line for a start says
`lib_available=True` when the library is in use.

## Live view while running (clock, memory, FreeRTOS tasks, instruction count)

Added on `feat/esp32-live-debug`. These need no gdb session; the guest keeps running.

- Memory and the FreeRTOS task list use the worker command `mem_read` (live read under the iothread lock, max 4096 bytes). The clock and instruction count use the worker command `perf` over the simulation socket.
- Poll rates: memory 2 Hz, tasks 1 Hz, clock 1 Hz. Register reads still need a halted guest.
- The retired-instruction count exists only when QEMU runs with `-icount` (opt-in via `VELXIO_ICOUNT_SHIFT`). On a default run the panel says it is not available.

### Measured cost of polling (qualified, not precise)

Same firmware, icount shift 4, free-running, 30 s window, ESP32-S3, one run each, on a 1-CPU machine (nproc 1):

| Panel | Retired insns per wall second | Guest seconds per wall second | loadavg (1 min) |
|---|---|---|---|
| closed | 21.27 M | 1.00 | 1.5 |
| open (mem 2 Hz, tasks 1 Hz, clock 1 Hz) | 18.90 M | 1.00 | 2.0 to 3.0 |

About 11% fewer retired instructions per wall second with the panel open. Guest time still advances 1:1 with wall time, so timers and clocks are not slowed; the cost is throughput. This is one run each and the load average differed between runs, so part of the difference may be machine noise. Do not read it as negligible, and do not quote it as a precise figure. No run without icount was measured.

### Instruction unit: proven by single-step only

With shift 4, stopped at a breakpoint, 20 Steps moved the counter by 20 and 30 Steps by 30 (50 expected, 50 observed). The unit is therefore retired instructions. This was not checked on a long run or a known-length loop, so there is no long-run accuracy figure and none should be quoted from this.

### Test coverage note

`mem_read` and `perf` run in the worker process and have no unit tests. That is not an oversight: their coverage is the real-browser runs against an ESP32-S3 (live memory advancing, task list, clock, insn count, single-step check). The FreeRTOS list walker (`frontend/src/utils/freertosTasks.ts`) has unit tests.
