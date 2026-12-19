FROM public.ecr.aws/lambda/python:3.12

RUN pip install --no-cache-dir \
    "numpy>=2.0" \
    "scipy>=1.14" \
    "rasterio>=1.4" \
    "pystac-client>=0.8" \
    "pyproj>=3.7" \
    "pillow>=11.0" \
    "boto3>=1.35"

RUN dnf install -y expat && dnf clean all

COPY backend/ ${LAMBDA_TASK_ROOT}/backend/

# Build-time gate: fail fast locally if any native .so or module import is missing
RUN python -c "import rasterio, scipy, pyproj, PIL; import backend.lambdas.planner, backend.lambdas.raster_worker, backend.lambdas.reducer, backend.lambdas.serve_api, backend.lambdas.explain_api; print('ALL HANDLERS IMPORTED OK')"

CMD ["backend.lambdas.planner.handler"]
