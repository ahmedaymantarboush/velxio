from pathlib import Path

from app.services import idf_discovery as d


def _tree(base: Path, dirname: str, major: int, minor: int, patch: int = 0) -> Path:
    root = base / dirname / "esp-idf"
    inc = root / "components" / "esp_common" / "include"
    inc.mkdir(parents=True)
    (inc / "esp_idf_version.h").write_text(
        f"#define ESP_IDF_VERSION_MAJOR   {major}\n#define ESP_IDF_VERSION_MINOR   {minor}\n"
        f"#define ESP_IDF_VERSION_PATCH   {patch}\n")
    return root


def test_header_beats_the_parent_directory_name(tmp_path: Path) -> None:
    # his ~/.espressif/v6.1/esp-idf is really 6.2
    root = _tree(tmp_path, "v6.1", 6, 2, 0)
    assert d.idf_version(root) == "6.2.0"


def test_header_beats_the_tree_directory_name(tmp_path: Path) -> None:
    root = tmp_path / "esp-idf-v5.3.6"
    inc = root / "components" / "esp_common" / "include"
    inc.mkdir(parents=True)
    (inc / "esp_idf_version.h").write_text(
        "#define ESP_IDF_VERSION_MAJOR 5\n#define ESP_IDF_VERSION_MINOR 5\n#define ESP_IDF_VERSION_PATCH 4\n")
    assert d.idf_version(root) == "5.5.4"


def test_version_txt_still_wins_over_the_header(tmp_path: Path) -> None:
    root = _tree(tmp_path, "v6.1", 6, 2, 0)
    (root / "version.txt").write_text("v6.1.0\n")
    assert d.idf_version(root) == "6.1.0"


def test_falls_back_to_directory_name_without_header(tmp_path: Path) -> None:
    root = tmp_path / "v6.1" / "esp-idf"
    root.mkdir(parents=True)
    assert d.idf_version(root) == "6.1.0"


def test_python_env_follows_the_real_minor(tmp_path: Path) -> None:
    for n in ("idf6.1_py3.14_env", "idf6.2_py3.15_env"):
        (tmp_path / "python_env" / n / "bin").mkdir(parents=True)
        (tmp_path / "python_env" / n / "bin" / "python").write_text("")
    root = _tree(tmp_path / "x", "v6.1", 6, 2, 0)
    v = d.idf_version(root)
    assert d._python_env(str(tmp_path), 6, v).endswith("idf6.2_py3.15_env")
