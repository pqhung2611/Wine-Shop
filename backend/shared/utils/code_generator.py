"""
Utility functions for generating business codes.
"""


def generate_code(prefix: str, last_number: int, length: int = 4) -> str:
    """
    Generate sequential business code.

    Example:
        generate_code("SO", 15)
        -> SO0016
    """

    next_number = last_number + 1

    return f"{prefix}{next_number:0{length}d}"