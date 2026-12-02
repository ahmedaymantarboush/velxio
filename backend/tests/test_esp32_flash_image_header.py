"""pad_to_flash_size must honour the flash size in the image header."""
from app.services.esp32_flash_image import header_flash_size, pad_to_flash_size

MB = 1024 * 1024


def _img(size_nibble: int, length: int = 0x9000) -> bytes:
    hdr = bytearray(b'\xff' * length)
    hdr[0:4] = bytes([0xE9, 3, 2, (size_nibble << 4) | 0x0F])
    return bytes(hdr)


def test_header_flash_size_decodes_nibble() -> None:
    assert header_flash_size(_img(2)) == 4 * MB
    assert header_flash_size(_img(4)) == 16 * MB
    assert header_flash_size(b'MicroPython') == 0


def test_trimmed_16mb_image_is_padded_to_16mb() -> None:
    assert len(pad_to_flash_size(_img(4))) == 16 * MB


def test_4mb_image_stays_4mb_and_bigger_content_still_rounds_up() -> None:
    assert len(pad_to_flash_size(_img(2))) == 4 * MB
    assert len(pad_to_flash_size(b'\x00' * (5 * MB))) == 8 * MB


def _img_at(offset: int, nibble: int) -> bytes:
    data = bytearray(b'\xff' * 0x9000)
    data[offset:offset + 4] = bytes([0xE9, 3, 2, (nibble << 4) | 0x0F])
    return bytes(data)


def test_header_found_at_0x1000_and_0x2000() -> None:
    assert header_flash_size(_img_at(0x1000, 4)) == 16 * MB
    assert header_flash_size(_img_at(0x2000, 3)) == 8 * MB
    assert len(pad_to_flash_size(_img_at(0x1000, 4))) == 16 * MB


def test_corrupt_nibble_is_ignored_not_an_error() -> None:
    for nibble in (5, 7, 15):
        assert header_flash_size(_img(nibble)) == 0
        assert len(pad_to_flash_size(_img(nibble))) == 4 * MB
