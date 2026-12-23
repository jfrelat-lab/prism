/*
 * api.c: OpenCL's host interface and OpenCL C's scalar built-ins, printed. tools/gate-opencl.mjs runs it
 * on PRISM and on the machine's own OpenCL and compares the lines. "~" marks a line of floats, which the
 * specification lets differ in their last bits; every other line is the same text everywhere.
 */
#include <stdio.h>
#include <string.h>
#ifdef __APPLE__
#include <OpenCL/opencl.h>
#else
#include <CL/cl.h>
#endif

static const char *source =
  "typedef struct { float w; int k[3]; } Rec;\n"
  "__constant int table[4] = { 3, 1, 4, 1 };\n"
  "int twice(__global const int *p, int i) { return 2 * p[i]; }\n"
  "__kernel void ids(__global int *out) {\n"
  "  size_t i = get_global_id(0) + get_global_size(0) * get_global_id(1);\n"
  "  out[i] = get_group_id(0) + 10 * get_group_id(1) + 100 * get_local_id(0) + 1000 * get_local_id(1) + 10000 * get_num_groups(0) + 100000 * get_local_size(1) + 1000000 * get_work_dim(); }\n"
  "__kernel void ints(__global const int *a, __global uint *b, const int add, __local int *tmp) {\n"
  "  int i = get_global_id(0); tmp[get_local_id(0)] = twice(a, i) + add;\n"
  "  b[8 * i + 0] = tmp[get_local_id(0)]; b[8 * i + 1] = max(a[i], 3); b[8 * i + 2] = min(a[i], -2); b[8 * i + 3] = clamp(a[i], -4, 5);\n"
  "  b[8 * i + 4] = as_uint((float)a[i]); b[8 * i + 5] = table[i & 3]; b[8 * i + 6] = (uint)a[i] >> 3; b[8 * i + 7] = (uint)(uchar)a[i] * 36969u; }\n"
  "__kernel void maths(__global const float *x, __global float *r) {\n"
  "  int i = get_global_id(0); float v = x[i]; __global float *o = r + 16 * i;\n"
  "  o[0] = sqrt(fabs(v)); o[1] = sin(v); o[2] = cos(v); o[3] = exp(v); o[4] = log(fabs(v) + 1.f); o[5] = pow(fabs(v), 1.f / 2.2f); o[6] = floor(v); o[7] = ceil(v);\n"
  "  o[8] = sign(v); o[9] = mix(v, 2.f, .25f); o[10] = step(.5f, v); o[11] = fmin(v, .5f); o[12] = fmax(v, .5f); o[13] = clamp(v, -1.f, 1.f); o[14] = atan2(v, 2.f); o[15] = fmod(v, .7f); }\n"
  "__kernel void records(__global Rec *r, Rec by) { int i = get_global_id(0); r[i].w += by.w; r[i].k[i % 3] = by.k[2] + i; }\n"
  "float macro(void) { return FACTOR; }\n";

static cl_context ctx; static cl_command_queue q; static cl_program prog; static cl_device_id dev;
static cl_mem buffer(size_t n, void *from) { cl_int e; cl_mem m = clCreateBuffer(ctx, CL_MEM_READ_WRITE | (from ? CL_MEM_COPY_HOST_PTR : 0), n, from, &e); if (e) printf("buffer %d\n", e); return m; }
static void show(const char *name, int e) { printf("%s: %d\n", name, e); }

int main(void) {
  cl_platform_id p; cl_uint n = 0; cl_int e; size_t size; char text[4096];
  int i;
  show("no room and no count", clGetPlatformIDs(0, NULL, NULL));
  clGetPlatformIDs(1, &p, &n); printf("platforms %u\n", n);
  show("device", clGetDeviceIDs(p, CL_DEVICE_TYPE_ALL, 1, &dev, &n));
  show("info too small", clGetDeviceInfo(dev, CL_DEVICE_NAME, 1, text, NULL));
  ctx = clCreateContext(NULL, 1, &dev, NULL, NULL, &e); show("context", e);
  q = clCreateCommandQueue(ctx, dev, 0, &e); show("queue", e);
  clCreateBuffer(ctx, CL_MEM_READ_WRITE, 0, NULL, &e); show("buffer of nothing", e);
  clCreateBuffer(ctx, CL_MEM_COPY_HOST_PTR, 4, NULL, &e); show("buffer from nowhere", e);

  { const char *bad = "__kernel void k(__global int *a) { a[0] = missing; }"; cl_program b = clCreateProgramWithSource(ctx, 1, &bad, NULL, &e);
    show("build of an error", clBuildProgram(b, 1, &dev, "", NULL, NULL));
    clGetProgramBuildInfo(b, dev, CL_PROGRAM_BUILD_LOG, sizeof text, text, &size); printf("its log names it: %d\n", strstr(text, "missing") != NULL);
    clCreateKernel(b, "k", &e); show("kernel of an unbuilt program", e); }

  prog = clCreateProgramWithSource(ctx, 1, &source, NULL, &e);
  show("build", clBuildProgram(prog, 1, &dev, "-D FACTOR=2.5f -DUNUSED", NULL, NULL));
  clCreateKernel(prog, "nobody", &e); show("no such kernel", e);

  { cl_kernel k = clCreateKernel(prog, "ids", &e); size_t g[2] = { 6, 4 }, l[2] = { 3, 2 }, odd[2] = { 4, 2 }; int out[24]; cl_mem m = buffer(sizeof out, NULL);
    show("no argument set", clEnqueueNDRangeKernel(q, k, 2, NULL, g, l, 0, NULL, NULL));
    show("argument of another size", clSetKernelArg(k, 0, 2, &m)); show("argument out of range", clSetKernelArg(k, 1, sizeof m, &m)); show("argument", clSetKernelArg(k, 0, sizeof m, &m));
    show("groups that do not divide", clEnqueueNDRangeKernel(q, k, 2, NULL, g, odd, 0, NULL, NULL)); show("no dimension", clEnqueueNDRangeKernel(q, k, 0, NULL, g, l, 0, NULL, NULL));
    show("run", clEnqueueNDRangeKernel(q, k, 2, NULL, g, l, 0, NULL, NULL));
    show("read past the end", clEnqueueReadBuffer(q, m, CL_TRUE, 4, sizeof out, out, 0, NULL, NULL)); clEnqueueReadBuffer(q, m, CL_TRUE, 0, sizeof out, out, 0, NULL, NULL);
    for (i = 0; i < 24; i++) printf("%d%s", out[i], i % 6 == 5 ? "\n" : " "); }

  { int a[8] = { 0, 1, -1, 7, -8, 1000000, -2147483647 - 1, 2147483647 }, add = 5; cl_uint out[64]; size_t g = 8, l = 4; cl_event ev; cl_int status = -1;
    cl_kernel k = clCreateKernel(prog, "ints", &e); cl_mem in = buffer(sizeof a, a), m = buffer(sizeof out, NULL), copy = buffer(sizeof out, NULL);
    clSetKernelArg(k, 0, sizeof in, &in); clSetKernelArg(k, 1, sizeof m, &m); clSetKernelArg(k, 2, sizeof add, &add);
    show("local with a value", clSetKernelArg(k, 3, 16, &add)); show("local", clSetKernelArg(k, 3, 16, NULL));
    show("run", clEnqueueNDRangeKernel(q, k, 1, NULL, &g, &l, 0, NULL, &ev)); show("wait", clWaitForEvents(1, &ev)); clGetEventInfo(ev, CL_EVENT_COMMAND_EXECUTION_STATUS, sizeof status, &status, NULL); show("status", status);
    show("copy", clEnqueueCopyBuffer(q, m, copy, 0, 0, sizeof out, 0, NULL, NULL)); clEnqueueReadBuffer(q, copy, CL_TRUE, 0, sizeof out, out, 0, NULL, NULL);
    for (i = 0; i < 64; i++) printf("%u%s", out[i], i % 8 == 7 ? "\n" : " "); }

  { float x[8] = { 0.f, 1.f, -1.f, .3f, -2.7f, 5.25f, -.001f, 3.1f }, out[128]; size_t g = 8; cl_kernel k = clCreateKernel(prog, "maths", &e); cl_mem in = buffer(sizeof x, x), m = buffer(sizeof out, NULL);
    clSetKernelArg(k, 0, sizeof in, &in); clSetKernelArg(k, 1, sizeof m, &m); clEnqueueNDRangeKernel(q, k, 1, NULL, &g, NULL, 0, NULL, NULL); clEnqueueReadBuffer(q, m, CL_TRUE, 0, sizeof out, out, 0, NULL, NULL);
    for (i = 0; i < 128; i++) printf("%s%.9g%s", i % 16 ? "" : "~ ", out[i], i % 16 == 15 ? "\n" : " "); }

  { struct { float w; int k[3]; } r[4], by = { .5f, { 0, 0, 40 } }; size_t g = 4; cl_kernel k = clCreateKernel(prog, "records", &e); cl_mem m;
    memset(r, 0, sizeof r); r[2].w = 1.f; m = buffer(sizeof r, r); clSetKernelArg(k, 0, sizeof m, &m); show("a struct by value", clSetKernelArg(k, 1, sizeof by, &by));
    clEnqueueNDRangeKernel(q, k, 1, NULL, &g, NULL, 0, NULL, NULL); clEnqueueReadBuffer(q, m, CL_TRUE, 0, sizeof r, r, 0, NULL, NULL);
    for (i = 0; i < 4; i++) printf("%g %d %d %d\n", r[i].w, r[i].k[0], r[i].k[1], r[i].k[2]); clGetKernelInfo(k, CL_KERNEL_FUNCTION_NAME, sizeof text, text, &size); printf("%s %d\n", text, (int)size); show("release", clReleaseKernel(k)); }
  return 0;
}
