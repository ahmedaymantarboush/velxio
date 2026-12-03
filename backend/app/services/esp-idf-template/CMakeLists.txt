cmake_minimum_required(VERSION 3.16)

# Arduino as ESP-IDF component (optional — only if ARDUINO_ESP32_PATH is set)
if(DEFINED ENV{ARDUINO_ESP32_PATH})
    set(EXTRA_COMPONENT_DIRS $ENV{ARDUINO_ESP32_PATH})
endif()

# User libraries — each subdirectory is a proper IDF component generated at build time
if(EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/user_libs")
    list(APPEND EXTRA_COMPONENT_DIRS "${CMAKE_CURRENT_SOURCE_DIR}/user_libs")
endif()

# Board identity defines written per-build by espidf_compiler (ARDUINO_<BOARD>,
# ARDUINO_USB_CDC_ON_BOOT/ARDUINO_USB_MODE when boards.txt declares CDC). Must
# run BEFORE project() so the definitions propagate to every component -- what
# `Serial` IS gets decided inside the arduino core's own sources.
include(${CMAKE_CURRENT_SOURCE_DIR}/velxio_board.cmake OPTIONAL)

include($ENV{IDF_PATH}/tools/cmake/project.cmake)
project(velxio-sketch)

# QEMU cannot finish the BBPLL self-calibration IDF 6.2 waits for (the
# I2C_MST_BBPLL_CAL_DONE bit never rises). 6.2's usb_serial_jtag connection
# monitor runs at SECONDARY priority 230 and calls rtc_clk_bbpll_add_consumer(),
# which spins on that bit forever: the log stops right after the core-dump
# partition line, with the CPU parked in clk_ll_bbpll_calibration_is_done().
# Nothing in an emulated board needs the 48 MHz USB PHY clock request, so the
# call is redirected to a no-op, and so is remove_consumer (else the
# monitor's later release logs "bbpll clk ref cnt mismatched!"). IDF 5.x / 6.1 never take that path and the
# wrap of a symbol nobody calls is harmless.
# file(GENERATE) touches the file only when the content changes, so a
# reconfigure does not rebuild the stub.
file(GENERATE OUTPUT "${CMAKE_BINARY_DIR}/velxio_qemu_shims.c" CONTENT
"void __wrap_rtc_clk_bbpll_add_consumer(void) {}\nvoid __wrap_rtc_clk_bbpll_remove_consumer(void) {}\n")
target_sources(${CMAKE_PROJECT_NAME}.elf PRIVATE "${CMAKE_BINARY_DIR}/velxio_qemu_shims.c")
target_link_options(${CMAKE_PROJECT_NAME}.elf PRIVATE "-Wl,--wrap=rtc_clk_bbpll_add_consumer" "-Wl,--wrap=rtc_clk_bbpll_remove_consumer")
