"""Smoke test: the sar_flood package is importable and pytest discovers this folder."""
import sar_flood


def test_package_imports_and_documents_phases():
    assert "Sentinel-1" in (sar_flood.__doc__ or "")
