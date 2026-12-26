/* The arithmetic of _Complex types, a line a case: tools/gate-expr.mjs holds PRISM to gcc's output. */
int printf(const char *, ...);
typedef _Complex double Z; typedef _Complex float F; typedef _Complex int I; typedef _Complex unsigned U; typedef _Complex short S; typedef _Complex signed char C;
static int calls; static double half_of(double x) { return x / 2; } static Z widen(F v) { return v; } struct with { int n; Z v; F w[2]; };
static Z z(double a, double b) { Z r; __real__ r = a; __imag__ r = b; return r; }
static F f(float a, float b) { F r; __real__ r = a; __imag__ r = b; return r; }
static I i(int a, int b) { I r; __real__ r = a; __imag__ r = b; return r; }
static S s(short a, short b) { S r; __real__ r = a; __imag__ r = b; return r; }
static Z next(void) { calls++; return z(calls, -calls); }
static void pz(const char *n, Z v) { printf("%s %.17g %.17g\n", n, __real__ v, __imag__ v); }
/* libgcc divides on the x87: the last digits are not double's */
static void pq(const char *n, Z v) { printf("%s %.12g %.12g\n", n, __real__ v, __imag__ v); }
static void pf(const char *n, F v) { printf("%s %.9g %.9g\n", n, __real__ v, __imag__ v); }
static void pi(const char *n, I v) { printf("%s %d %d\n", n, __real__ v, __imag__ v); }
static Z file = 1.5 + 2.5i; static F filef = 3.0f - 4.0fi;
static Z real_arg(Z v) { return v; }

int main(void) {
  _Complex alone = 0.5; Z a = z(1.25, -3.5), b = z(0.1, 7.25), c; F p = f(1.1f, 2.3f), q = f(-0.7f, 5.9f), r; I m = i(7, -3), n = i(-100, 12345); S h = s(30000, -20000); U u; C k;
  int t; double d;
  pz("add", a + b); pz("sub", a - b); pz("mul", a * b); pq("div", a / b); pq("div_swap", b / a);
  pf("addf", p + q); pf("subf", p - q); pf("mulf", p * q); pf("divf", p / q); pf("divf_swap", q / p);
  pi("addi", m + n); pi("subi", m - n); pi("muli", m * n); pi("muli_wrap", i(123456789, 987654321) * i(1000003, 77777777));
  pi("divi", n / m); pi("divi_swap", m / i(1, 2)); pi("divi_exact", i(-5, 10) / i(1, 2)); __real__ u = 4000000000u; __imag__ u = 7; u = u / 3u; printf("divu %u %u\n", __real__ u, __imag__ u);
  pz("mixed", p * a); pz("mixed_real", a * 2 + 1.0f); pq("real_left", 2.0 / b); pz("int_left", 3 - a);
  pz("neg", -a); pz("conj", ~a); pz("plus", +a); pf("negf", -p); pi("negi", -m); h = -h; pi("negs", h); k = (C)i(-128, 5); k = -k; pi("negc", k);
  c = a; c += b; pz("add_eq", c); c *= 2; pz("mul_eq", c); c -= p; pz("sub_eq", c); c /= b; pq("div_eq", c); r = p; r += 1; pf("addf_eq", r); r *= a; pf("mulf_eq", r); m += 5; pi("addi_eq", m);
  h = s(30000, 20000); h += s(10000, 20000); pi("adds_wrap", h); u = 5; u -= 6; printf("unsigned %u %u\n", __real__ u, __imag__ u);
  printf("cmp %d%d%d%d %d%d\n", a == a, a != a, a == b, a != b, a == 1.25, z(2, 0) == 2);
  printf("truth %d%d%d %d%d %d\n", a ? 1 : 0, z(0, 0) ? 1 : 0, z(0, 1) ? 1 : 0, !a, !z(0, 0), z(0, 2) && z(3, 0));
  t = 0; if (z(0, -0.0)) t = 1; while (next()) { if (calls > 3) break; } printf("loop %d %d\n", t, calls);
  pz("once", next() * next() + next()); printf("calls %d\n", calls);
  pz("cast_f", (Z)p); pf("cast_z", (F)b); pi("cast_i", (I)b); pz("cast_int", (Z)m); d = (double)a; t = (int)b; printf("to_real %g %d %g\n", d, t, (float)p);
  pz("from_real", real_arg(2)); pz("imag", 2.0i); pf("imagf", 1.5fi); pz("file", file); pf("filef", filef);
  d = __real__ next(); printf("half %g %g %g %g\n", d, __imag__ next(), __real__ 5.0, __imag__ 5.0); __imag__ a = 9; __real__ a += 1; pz("half_set", a);
  { Z arr[3] = { 1.0, 2.0i, 3.0 + 4.0i }; pz("arr0", arr[0]); pz("arr1", arr[1]); pz("arr2", arr[2]); }
  c = (a = b); pz("chain", c); c = (calls++, b); pz("comma", c); c = calls > 1 ? a : b; pz("cond", c); c = calls > 1 ? a + b : b; pz("cond_val", c);
  pz("builtin", __builtin_conj(b)); printf("crealimag %g %g %g\n", __builtin_creal(b), __builtin_cimag(b), __builtin_cimagf(p));
  pz("stmt", ({ Z w = a; w * b; })); printf("arg %g\n", half_of(a)); pz("widen", widen(p)); { struct with w = { 1, 2.0 + 1.0i, { 3.0f, 4.0fi } }; pz("member", w.v); pf("member0", w.w[0]); pf("member1", w.w[1]); }
  printf("size %d %d %d %d %d\n", (int)sizeof(S), (int)sizeof alone, (int)sizeof(Z), (int)sizeof(F), (int)sizeof a);
  return 0;
}
