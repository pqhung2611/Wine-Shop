"""
Money utility functions.
"""


def format_currency(amount) -> str:
    """
    Format number using thousands separator.
    """

    return f"{amount:,.0f}"