/* opencl-replay.c <file>: an execution tools/gate-opencl.mjs recorded, run on Apple's OpenCL; its buffers against PRISM's */
#include <OpenCL/opencl.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
int main(int c, char **v) {
  static char src[1 << 16]; FILE *f = fopen("rendering_kernel.cl", "r"); fread(src, 1, sizeof src - 1, f); fclose(f);
  cl_platform_id p; cl_device_id d; cl_int e; clGetPlatformIDs(1, &p, 0); clGetDeviceIDs(p, CL_DEVICE_TYPE_GPU, 1, &d, 0);
  cl_context x = clCreateContext(0, 1, &d, 0, 0, &e); cl_command_queue q = clCreateCommandQueue(x, d, 0, &e);
  const char *s = src; cl_program g = clCreateProgramWithSource(x, 1, &s, 0, &e); e = clBuildProgram(g, 1, &d, c > 2 ? v[2] : "-I. -D__APPLE__", 0, 0);
  if (e) { char log[4096]; clGetProgramBuildInfo(g, d, CL_PROGRAM_BUILD_LOG, 4096, log, 0); printf("build %d %s\n", e, log); return 1; }
  cl_kernel k = clCreateKernel(g, "RadianceGPU", &e);
  f = fopen(v[1], "rb"); unsigned h[8]; fread(h, 4, 8, f); cl_mem m[16] = {0}; char *after[16]; unsigned len[16];
  for (unsigned i = 0; i < h[7]; i++) { unsigned t[2]; fread(t, 4, 2, f); char *b = malloc(t[1]); fread(b, 1, t[1], f); len[i] = t[1];
    if (t[0]) { m[i] = clCreateBuffer(x, CL_MEM_READ_WRITE | CL_MEM_COPY_HOST_PTR, t[1], b, &e); after[i] = malloc(t[1]); fread(after[i], 1, t[1], f); clSetKernelArg(k, i, sizeof(cl_mem), &m[i]); }
    else clSetKernelArg(k, i, t[1], b); }
  size_t G[3] = {h[1], h[2], h[3]}, L[3] = {h[4], h[5], h[6]}; e = clEnqueueNDRangeKernel(q, k, h[0], 0, G, L, 0, 0, 0); clFinish(q); if (e) { printf("run %d\n", e); return 1; }
  for (int i = 0; i < 16; i++) if (m[i]) { char *b = malloc(len[i]); clEnqueueReadBuffer(q, m[i], 1, 0, len[i], b, 0, 0, 0);
    if (i == 0) { float *a = (float *)b, *o = (float *)after[i]; int n = len[i] / 12, off[4] = {0}; double sa = 0, so = 0; for (int j = 0; j < n; j++) { double w = 0; for (int z = 0; z < 3; z++) { double t = fabs(a[3*j+z] - o[3*j+z]) / (1e-3 + fabs(a[3*j+z])); if (t > w) w = t; sa += a[3*j+z]; so += o[3*j+z]; } off[0] += w > 0; off[1] += w > 1e-4; off[2] += w > 1e-2; off[3] += w > .1; }
      printf("colors: %d pixels; differ at all %d, >1e-4 %d, >1%% %d, >10%% %d; mean %.6f native %.6f PRISM\n", n, off[0], off[1], off[2], off[3], sa / n / 3, so / n / 3); }
    else { int n = len[i] / 4, off = 0; for (int j = 0; j < n; j++) off += memcmp(b + 4 * j, after[i] + 4 * j, 4) != 0; printf("arg %d: %d of %d words differ\n", i, off, n); } }
}
