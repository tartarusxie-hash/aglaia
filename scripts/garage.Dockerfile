FROM dxflrs/garage@sha256:4b5a318fc9fe2fbec5d3af590eeafe05d83492e6411266fa0b9e215c20264013
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD ["/garage", "status"]
