import math

from rest_framework.pagination import PageNumberPagination

from shared.responses.responses import ApiResponse


class StandardPagination(PageNumberPagination):
    """page/page_size pagination (page_size capped at 100).

    Response keeps the legacy envelope for old frontends and also
    exposes the flat {count, page, page_size, results} contract:

        {success, message, data: [...results],
         pagination: {count, total_records, page, page_size,
                      total_pages, has_next, has_previous},
         count, page, page_size, results: [...results]}
    """

    page_size = 20
    page_size_query_param = "page_size"
    max_page_size = 100

    def get_page_size(self, request):
        # Accept per_page/limit as aliases of page_size.
        for param in ("page_size", "per_page", "limit"):
            raw = request.query_params.get(param)
            if raw not in (None, ""):
                try:
                    size = int(raw)
                except (TypeError, ValueError):
                    return self.page_size
                if size <= 0:
                    return self.page_size
                return min(size, self.max_page_size)
        return self.page_size

    def get_paginated_response(self, data):
        page_size = self.get_page_size(self.request) or self.page_size
        count = self.page.paginator.count
        pagination = {
            "count": count,
            "page": self.page.number,
            "page_size": page_size,
            "total_records": count,
            "total_pages": math.ceil(count / page_size) if count else 0,
            "has_next": self.page.has_next(),
            "has_previous": self.page.has_previous(),
        }
        return ApiResponse.success(
            data=data, pagination=pagination,
            count=count, page=self.page.number, page_size=page_size,
            results=data)
