"""
Datetime utility functions.
"""

from django.utils import timezone


def now():
    """
    Return current timezone-aware datetime.
    """

    return timezone.now()