from rest_framework import status
from rest_framework.response import Response


class ApiResponse:
    """Uniform envelope: {success, message, data[, pagination|errors]}."""

    @staticmethod
    def success(data=None, message="OK", status_code=status.HTTP_200_OK,
                pagination=None, **extra):
        body = {"success": True, "message": message, "data": data}
        if pagination is not None:
            body["pagination"] = pagination
        # Flat list contract ({count, page, page_size, results}) rides
        # alongside the legacy envelope; see StandardPagination.
        body.update(extra)
        return Response(body, status=status_code)

    @staticmethod
    def error(message="Request failed.", errors=None,
              status_code=status.HTTP_400_BAD_REQUEST):
        body = {"success": False, "message": str(message), "data": None}
        if errors is not None:
            body["errors"] = errors
        return Response(body, status=status_code)
