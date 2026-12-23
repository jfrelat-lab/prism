// opencl-c.js — OpenCL C's language and built-in functions, as text PRISM's C compiler reads.
//
// A kernel is C99 plus address spaces, work-item functions and overloaded maths. The spaces are macros
// that vanish here: on this device every space is the kernel's one memory. The overloaded functions are
// macros picking by the type of the argument, in single precision: the device has no cl_khr_fp64, as
// most GPUs have not, so a float argument is never widened.
//
// NOT HERE, and refused when the kernel is built rather than computed wrongly: the vector types (float4
// and the rest), images and samplers, atomics, and barrier() -- work-items run to their end one after
// the other, which is the order OpenCL allows only when none waits for another.

const F1 = ['sqrt', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'exp', 'log', 'log2', 'log10', 'floor', 'ceil', 'fabs'];
const F2 = ['pow', 'fmod', 'atan2'];
// native_ and half_: the same functions with the precision left to the device.
const NATIVE = ['sqrt', 'sin', 'cos', 'tan', 'exp', 'log', 'log2', 'log10'];

// Words of the text once its macros are expanded: what this device cannot do, by the name the build log gives it.
export const REFUSED = [
  [/^(barrier|work_group_barrier|mem_fence|read_mem_fence|write_mem_fence)$/, 'barriers'],
  [/^(?:u?(?:char|short|int|long)|float|double|half)(?:2|3|4|8|16)$/, 'vector types'],
  [/^(?:image[123]d_t|sampler_t|event_t)$/, 'images, samplers and events'],
  [/^atom(?:ic)?_\w+$/, 'atomics'],
  [/^double$/, 'double (cl_khr_fp64)'],
];

// The address spaces and __kernel stay words of the expanded text, which opencl.js reads and then drops.
export const OPENCL_C = `
#define __OPENCL_VERSION__ 110
#define CL_VERSION_1_0 100
#define CL_VERSION_1_1 110
#define __OPENCL_C_VERSION__ 110
#define __ENDIAN_LITTLE__ 1
#define kernel __kernel
#define global __global
#define local __local
#define private __private
#define constant __constant
typedef unsigned char uchar;
typedef unsigned short ushort;
typedef unsigned int uint;
typedef unsigned int size_t;
typedef int ptrdiff_t;
#define NULL ((void *)0)
#define M_PI_F 3.14159274101257f
#define M_PI_2_F 1.57079637050629f
#define M_PI_4_F 0.78539818525314f
#define M_1_PI_F 0.31830987334251f
#define M_E_F 2.71828174591064f
#define MAXFLOAT 0x1.fffffep127f
#define FLT_MAX 0x1.fffffep127f
#define FLT_MIN 0x1.0p-126f
#define FLT_EPSILON 0x1.0p-23f
#define INT_MAX 0x7fffffff
#define INT_MIN (-0x7fffffff - 1)
#define UINT_MAX 0xffffffffU
static uint __cl_dim, __cl_global[3], __cl_local[3], __cl_offset[3], __cl_group[3], __cl_item[3];
static uint get_work_dim(void) { return __cl_dim; }
static size_t get_global_size(uint d) { return d < 3 ? __cl_global[d] : 1; }
static size_t get_local_size(uint d) { return d < 3 ? __cl_local[d] : 1; }
static size_t get_num_groups(uint d) { return d < 3 ? __cl_global[d] / __cl_local[d] : 1; }
static size_t get_global_offset(uint d) { return d < 3 ? __cl_offset[d] : 0; }
static size_t get_group_id(uint d) { return d < 3 ? __cl_group[d] : 0; }
static size_t get_local_id(uint d) { return d < 3 ? __cl_item[d] : 0; }
static size_t get_global_id(uint d) { return d < 3 ? __cl_offset[d] + __cl_group[d] * __cl_local[d] + __cl_item[d] : 0; }
${F1.map((n) => `extern float ${n}f(float);\n#define ${n}(x) ${n}f(x)`).join('\n')}
${F2.map((n) => `extern float ${n}f(float, float);\n#define ${n}(x, y) ${n}f(x, y)`).join('\n')}
${NATIVE.map((n) => `#define native_${n}(x) ${n}f(x)\n#define half_${n}(x) ${n}f(x)`).join('\n')}
#define native_powr(x, y) powf(x, y)
#define powr(x, y) powf(x, y)
static float __cl_rsqrt(float x) { return 1.f / sqrtf(x); }
#define rsqrt(x) __cl_rsqrt(x)
#define native_rsqrt(x) __cl_rsqrt(x)
#define half_rsqrt(x) __cl_rsqrt(x)
#define native_recip(x) (1.f / (float)(x))
#define native_divide(x, y) ((float)(x) / (float)(y))
#define mad(a, b, c) ((float)(a) * (float)(b) + (float)(c))
#define radians(x) (0.01745329251994f * (float)(x))
#define degrees(x) (57.2957795130823f * (float)(x))
static float __cl_sign(float x) { return x > 0.f ? 1.f : x < 0.f ? -1.f : x == 0.f ? x : 0.f; }
#define sign(x) __cl_sign(x)
static float __cl_mix(float x, float y, float a) { return x + (y - x) * a; }
#define mix(x, y, a) __cl_mix(x, y, a)
static float __cl_step(float e, float x) { return x < e ? 0.f : 1.f; }
#define step(e, x) __cl_step(e, x)
#define max(x, y) ({ __typeof__((x) + (y)) __a = (x), __b = (y); __a < __b ? __b : __a; })
#define min(x, y) ({ __typeof__((x) + (y)) __a = (x), __b = (y); __b < __a ? __b : __a; })
#define fmax(x, y) ({ float __a = (x), __b = (y); __a != __a || __a < __b ? __b : __a; })
#define fmin(x, y) ({ float __a = (x), __b = (y); __a != __a || __b < __a ? __b : __a; })
#define clamp(x, l, h) ({ __typeof__((x) + (l) + (h)) __c = (x), __l = (l), __h = (h); __c = __c < __l ? __l : __c; __h < __c ? __h : __c; })
#define isnan(x) ({ float __a = (x); __a != __a; })
#define as_float(x) ({ union { __typeof__(x) __i; float __f; } __u; __u.__i = (x); __u.__f; })
#define as_int(x) ({ union { __typeof__(x) __f; int __i; } __u; __u.__f = (x); __u.__i; })
#define as_uint(x) ({ union { __typeof__(x) __f; uint __i; } __u; __u.__f = (x); __u.__i; })
#define convert_float(x) ((float)(x))
#define convert_int(x) ((int)(x))
#define convert_uint(x) ((uint)(x))
`;

/**
 * What runs `kernel` (its name; its parameters as declarations, and as typedefs of
 * __cl_t_<kernel>_<index>): the loop over the work-items, group after group, its arguments read from a block of ARG_SLOT bytes each, and their sizes.
 */
export const ARG_SLOT = 256;
export const itemLoop = ({ name, params }) => {
  const list = params.map((p) => p.text).join(', ') || 'void', names = params.map((p) => p.name).join(', ');
  return `
static void __cl_loop_${name}(${list}) {
  uint nx = __cl_global[0] / __cl_local[0], ny = __cl_global[1] / __cl_local[1], nz = __cl_global[2] / __cl_local[2];
  for (__cl_group[2] = 0; __cl_group[2] < nz; __cl_group[2]++)
  for (__cl_group[1] = 0; __cl_group[1] < ny; __cl_group[1]++)
  for (__cl_group[0] = 0; __cl_group[0] < nx; __cl_group[0]++)
    for (__cl_item[2] = 0; __cl_item[2] < __cl_local[2]; __cl_item[2]++)
    for (__cl_item[1] = 0; __cl_item[1] < __cl_local[1]; __cl_item[1]++)
    for (__cl_item[0] = 0; __cl_item[0] < __cl_local[0]; __cl_item[0]++)
      ${name}(${names});
}
${params.map((p) => `typedef ${p.typedef};`).join('\n')}
uint __cl_size_${name}(uint i) { switch (i) { ${params.map((_, i) => `case ${i}: return sizeof(__cl_t_${name}_${i});`).join(' ')} } return 0; }
void __cl_run_${name}(uchar *a, uint *r) {
  uint i;
  __cl_dim = r[0];
  for (i = 0; i < 3; i++) { __cl_global[i] = r[1 + i]; __cl_local[i] = r[4 + i]; __cl_offset[i] = r[7 + i]; }
  __cl_loop_${name}(${params.map((_, i) => `*(__cl_t_${name}_${i} *)(a + ${i * ARG_SLOT})`).join(', ')});
}
`;
};
