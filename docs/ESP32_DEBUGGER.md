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
