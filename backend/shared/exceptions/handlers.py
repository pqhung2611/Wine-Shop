import logging

from django.core.exceptions import PermissionDenied, ValidationError
from django.db import IntegrityError
from django.http import Http404
from rest_framework import status
from rest_framework.views import exception_handler

from shared.responses.responses import ApiResponse

logger = logging.getLogger(__name__)


def custom_exception_handler(exc, context):
    """Wrap every DRF error in the ApiResponse envelope."""
    if isinstance(exc, Http404):
        return ApiResponse.error(message="Not found.", status_code=status.HTTP_404_NOT_FOUND)
    if isinstance(exc, PermissionDenied):
        return ApiResponse.error(message=str(exc) or "Permission denied.",
                                 status_code=status.HTTP_403_FORBIDDEN)
    if isinstance(exc, ValidationError):
        return ApiResponse.error(message="Validation failed.",
                                 errors=getattr(exc, "message_dict", exc.messages),
                                 status_code=status.HTTP_400_BAD_REQUEST)

    response = exception_handler(exc, context)
    if response is not None:
        data = response.data
        detail = data.get("detail") if isinstance(data, dict) else None
        return ApiResponse.error(
            message=str(detail) if detail else "Request failed.",
            errors=data,
            status_code=response.status_code,
        )
    if isinstance(exc, IntegrityError):
        logger.exception("Database integrity error")
        return ApiResponse.error(message="Database integrity error.",
                                 status_code=status.HTTP_400_BAD_REQUEST)
    logger.exception("Unhandled API error")
    return ApiResponse.error(message="Internal server error.",
                             status_code=status.HTTP_500_INTERNAL_SERVER_ERROR)
