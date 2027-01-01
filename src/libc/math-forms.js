/*
 * <math.h>'s double functions that C99 also gives in float (name + 'f') and long double (name + 'l') forms
 * (7.12), and that gcc also spells __builtin_<form>. libstdc++ 4.9's <cmath> names all three in C++11
 * (`using ::acoshl;`, `__builtin_acoshf(__x)`). src/compile.js derives the signatures of the forms from the
 * double entry, src/runtime/runtime.js their implementations; both read this one list.
 *
 * A long double form is the double one: PRISM has long double only as an IEEE double (compile.longDouble: 64).
 */
export const C99_MATH_FORMS = ('acos asin atan atan2 ceil cos cosh exp fabs floor fmod frexp ldexp log log10 modf pow sin sinh sqrt tan tanh '
  + 'acosh asinh atanh cbrt copysign erf erfc exp2 expm1 fdim fma fmax fmin hypot ilogb llrint llround log1p log2 logb lrint lround '
  + 'nan nearbyint nextafter nexttoward remainder remquo rint round scalbln scalbn trunc').split(' ');

/* The forms whose result is an integer, not a floating value: a float form does not round it to a float. */
export const INTEGER_RESULT = new Set(['ilogb', 'llrint', 'llround', 'lrint', 'lround']);
