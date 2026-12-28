from rest_framework.pagination import PageNumberPagination


class StandardPagination(PageNumberPagination):
    """Every list endpoint: ?page=2&page_size=50  (allowed sizes up to 100; default 10)."""

    page_size = 10
    page_size_query_param = "page_size"
    max_page_size = 100
