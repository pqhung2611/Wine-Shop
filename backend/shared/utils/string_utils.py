"""
String utility functions.
"""

from django.utils.text import slugify


def slugify_name(value: str) -> str:
    """
    Generate URL-friendly slug.
    """

    return slugify(value)