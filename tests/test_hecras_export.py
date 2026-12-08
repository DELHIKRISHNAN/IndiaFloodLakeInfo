"""Tests for the HEC-RAS .u01 value layout."""
from hecras.export import format_u01_values


def test_u01_values_are_10_per_line_in_8_char_fields():
    values = [100.0 + i for i in range(31)]
    lines = format_u01_values(values)
    assert len(lines) == 4  # 10 + 10 + 10 + 1
    assert [len(l) for l in lines] == [80, 80, 80, 8]
    assert lines[0][:8] == "  100.00"
    assert lines[3] == "  130.00"


def test_u01_missing_values_stay_null_never_zero():
    lines = format_u01_values([None, 5.0])
    assert lines == ["    NULL    5.00"]
