// gate-cxx.mjs — PRISM's C++ front end (src/cxx) runs a program; g++ runs the same source; they agree.
//
// The method is gate-run.mjs's, for .cpp: everything written to stdout, byte for byte, and the exit
// status, against g++ -std=gnu++98 in the oracle container. Each case is one thing the language
// promises that C has no word for -- when a constructor runs, which overload a call means, what a
// virtual call reaches, when a temporary dies -- written so that getting it wrong prints something
// else. Constructors and destructors PRINT in several cases: the order and the count of those lines
// is the lifetime rule under test.
//
// The subset is the one src/cxx/parse.js states: exceptions of scalar and pointer types only, no
// typeid, no member templates, no virtual bases. Seven cases were written for ScummVM 0.6.1 (namespaces, function templates and their
// value parameters, two polymorphic bases and dynamic_cast, pointers to member functions, conditions
// that declare, file-scope aggregates that read variables, functions used before their definition),
// each on the shape that program has.
//
//   node tools/gate-cxx.mjs [--verbose] [filter]
import { version } from './oracle.mjs';
import { referenceCases } from './ref-cache.mjs';
import { join } from 'node:path';
import { compile, compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { cxxForTarget } from '../src/cxx/index.js';

const VERBOSE = process.argv.includes('--verbose');
const FILTER = process.argv.slice(2).find((a) => !a.startsWith('--')) ?? null;
const cases = [];
const C = (name, src) => cases.push({ name, src });
// A case in the C++11 subset (src/cxx/parse.js): g++ -std=gnu++11 against compile.cxx.std gnu++11.
const C11 = (name, src) => cases.push({ name, src, std: 'gnu++11' });

C('class-methods-operators', `
#include <stdio.h>
class Vec {
public:
    float x, y;
    Vec() : x(0), y(0) {}
    Vec(float a, float b) : x(a), y(b) {}
    Vec operator+(const Vec &o) const { return Vec(x + o.x, y + o.y); }
    Vec &operator+=(const Vec &o) { x += o.x; y += o.y; return *this; }
    Vec operator-() const { return Vec(-x, -y); }
    bool operator==(const Vec &o) const { return x == o.x && y == o.y; }
    float dot(const Vec &o) const { return x * o.x + y * o.y; }
    float &operator[](int i) { return i ? y : x; }
    float operator[](int i) const { return i ? y : x; }
};
static Vec scale(const Vec &v, float s) { return Vec(v.x * s, v.y * s); }
Vec operator*(float s, const Vec &v) { return scale(v, s); }
int main() {
    Vec a(1, 2), b(3, 4);
    Vec c = a + b;
    c += scale(a, 2);
    c[0] = c[0] + 10;
    const Vec d = -(2 * c);
    printf("%g %g %g %g %g %d %d\\n", c.x, c.y, a.dot(b), d[0], d[1], a == b, a == Vec(1, 2));
    return 0;
}
`);

// A friend defined in its class names the class's nested types and statics unqualified: its names
// are looked up from in the class, though it is a function of the namespace (SuperTuxKart's
// RaceManager compares its nested KartStatus with one).
C('friend-names-nested-type', `
#include <stdio.h>
class Race {
public:
    struct Status { int score; Status(int s) : score(s) {} };
    enum { BONUS = 7 };
    friend bool operator<(const Status &a, const Status &b) { return a.score + BONUS < b.score; }
    friend int bonus(const Status &s, int k = BONUS) { return s.score * k; }
};
int main() {
    Race::Status a(3), b(9), c(12);
    printf("%d %d %d %d\\n", a < b, b < c, bonus(a), bonus(b, 2));
    return 0;
}
`);

// A parameter declared `const V3` (a typedef'd array) is a pointer to const float: a const float *
// argument is accepted, and the overload on it is chosen by that constness.
C('const-typedef-array-param', `
#include <stdio.h>
typedef float V3[3];
inline void copy3(V3 dst, const V3 src) { dst[0] = src[0]; dst[1] = src[1]; dst[2] = src[2]; }
static int which(float *) { return 1; }
static int which(const float *) { return 2; }
struct S { float c[3]; const float *center() const { return c; } };
int main() {
    S s = { { 1, 2, 3 } };
    V3 v; copy3(v, s.center());
    const V3 k = { 4, 5, 6 };
    printf("%g %g %g %d %d\\n", v[0], v[1], v[2], which(v), which(k));
    return 0;
}
`);

// An assignment is an lvalue: a reference binds to an element assigned (`push_back(a[i] = new T)`),
// to a scalar assigned, and a compound assignment applies to it.
C('assignment-is-an-lvalue', `
#include <stdio.h>
struct S { int v; S(int x) : v(x) {} };
static int seen(S *const &p) { return p->v; }
static int bump(int &r) { return ++r; }
int main() {
    S *arr[2];
    int a = seen(arr[0] = new S(4));
    int x = 0, y;
    int b = bump(y = x + 7);
    (x = 3) += 2;
    printf("%d %d %d %d %d\\n", a, arr[0]->v, b, y, x);
    return 0;
}
`);

// `(T)x` and static_cast<T>(x) to a class from a non-class value are T(x): one temporary, built by
// the constructor and destroyed once (STLport's string freed its buffer twice through a bitwise copy).
C('cast-to-class-builds-one-temporary', `
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
static int made, gone;
struct Str {
    char *p;
    Str(const char *s) : p(strdup(s)) { made++; }
    Str(const Str &o) : p(strdup(o.p)) { made++; }
    ~Str() { gone++; p[0] = '#'; free(p); }
    Str &operator=(const Str &o) { char *q = strdup(o.p); free(p); p = q; return *this; }
};
static Str cat(const Str &a, const Str &b) {
    char buf[64]; strcpy(buf, a.p); strcat(buf, b.p); return Str(buf);
}
static int len(const Str &s) { return (int)strlen(s.p); }
int main() {
    const char *n = "zip";
    Str s("");
    s = cat(s, (Str)n);
    int a = len((Str)n) + len(static_cast<Str>("bowl"));
    printf("%s %d made=%d gone=%d\\n", s.p, a, made, gone);
    return 0;
}
`);

// A variable and a class of one name (<time.h>'s `long timezone` and `struct timezone`): the
// elaborated name finds the class however it is redeclared, so the two prototypes are one function.
C('tag-beside-variable', `
#include <stdio.h>
extern long zone;
long zone = 5;
struct zone;
int when(struct zone *z);
struct zone { int minutes; };
int when(struct zone *z);
int when(struct zone *z) { return z ? z->minutes : -1; }
int main() { struct zone z = { 60 }; printf("%d %d %ld\\n", when(&z), when(0), zone); return 0; }
`);

// `new V3` of a typedef'd array is new float[3]: a pointer to the element, one per slot, and a class
// element's constructor runs for each.
C('new-typedef-array', `
#include <stdio.h>
typedef float V3[3];
struct P { int v; P() : v(9) {} };
typedef P P2[2];
int main() {
    float *f = new V3;
    f[0] = 1; f[1] = 2; f[2] = 3;
    P *p = new P2;
    printf("%g %d %d %d\\n", f[0] + f[1] + f[2], p[0].v, p[1].v, (int)sizeof(V3));
    delete[] f; delete[] p;
    return 0;
}
`);

// `new (where) T[n]` builds n objects at that address with the default constructor, and no count
// in front: the first object is at `where` itself.
C('placement-new-array', `
#include <stdio.h>
#include <stdlib.h>
#include <new>
struct H { int a, b; H() : a(7), b(-1) {} };
int main() {
    void *mem = malloc(sizeof(H) * 4);
    H *h = new (mem) H[4];
    for (int i = 0; i < 4; i++) h[i].b = i;
    printf("%d %d %d %d\\n", (void *)h == mem, h[0].a, h[3].a, h[3].b);
    free(mem);
    return 0;
}
`);

// A reference to an array binds only an array of its bound: float[3] picks the float (&)[3]
// overload, float[4] the other, and a non-template beats the template that matches as well.
C('array-ref-overload-by-bound', `
#include <stdio.h>
typedef float V3[3]; typedef float V4[4];
struct L {
    template<class T> int get(const char *, T &) const { return 0; }
    int get(const char *, V4 &) const { return 4; }
    int get(const char *, V3 &) const { return 3; }
};
int main() { L l; float a[3]; float b[4]; float c; printf("%d %d %d\\n", l.get("x", a), l.get("x", b), l.get("x", c)); return 0; }
`);

// A class caught by value with no name: matched by type, a derived object by its base, in order.
C('catch-class-by-value-unnamed', `
#include <stdio.h>
struct Err { int code; Err(int c) : code(c) {} };
struct Late : Err { Late() : Err(7) {} };
struct Other { };
static int step = 0;
static void fail(int how) { step++; if (how == 1) throw Err(3); if (how == 2) throw Late(); if (how == 3) throw Other(); }
int main() {
    for (int how = 0; how < 4; how++) {
        try { fail(how); printf("ok%d ", how); }
        catch (Other) { printf("other%d ", how); }
        catch (Err) { printf("err%d ", how); }
    }
    printf("%d\\n", step);
    return 0;
}
`);

// A pointer converts to void* and to bool, both conversions, but the one to bool is the worse
// ([over.ics.rank]): print(p) is print(const void*), as `cout << p` is.
C('pointer-to-bool-ranks-last', `
#include <stdio.h>
struct Node { int v; };
static const char *print(bool b) { return b ? "bool:true" : "bool:false"; }
static const char *print(const void *p) { return p ? "void*:set" : "void*:null"; }
static int pick(bool) { return 1; }
static int pick(const void *) { return 2; }
int main() {
    Node n = { 3 };
    Node *p = &n, *q = 0;
    printf("%s %s %d %d\\n", print(p), print(q), pick(p), pick(true));
    return 0;
}
`);

// The order: bases before members before the body; destruction the reverse; a block's objects die
// at its brace, last first; a return runs every destructor on its way out.
C('lifetime-order', `
#include <stdio.h>
struct Noisy {
    int id;
    Noisy(int i) : id(i) { printf("+%d ", id); }
    Noisy(const Noisy &o) : id(o.id + 100) { printf("c%d ", id); }
    ~Noisy() { printf("-%d ", id); }
};
struct Base { Noisy b; Base() : b(1) { printf("B "); } ~Base() { printf("~B "); } };
struct Derived : Base {
    Noisy m2, m1;
    Derived() : m1(3), m2(2) { printf("D "); }       // listed backwards: declaration order rules
    ~Derived() { printf("~D "); }
};
static int early(int n) {
    Noisy a(10);
    if (n) { Noisy b(11); return 1; }
    Noisy c(12);
    return 0;
}
static void loop() {
    for (int i = 0; i < 3; i++) {
        Noisy x(20 + i);
        if (i == 1) continue;
        if (i == 2) break;
        printf("body ");
    }
}
int main() {
    { Derived d; printf("| "); }
    printf("\\n");
    printf("%d ", early(1)); printf("%d\\n", early(0));
    loop();
    printf("\\n");
    return 0;
}
`);

C('virtual-dispatch', `
#include <stdio.h>
class Shape {
public:
    virtual ~Shape() { printf("~Shape "); }
    virtual float area() const { return 0; }
    virtual const char *name() const = 0;
    void describe() const { printf("%s %g\\n", name(), area()); }
};
class Rect : public Shape {
protected:
    float w, h;
public:
    Rect(float a, float b) : w(a), h(b) {}
    ~Rect() { printf("~Rect "); }
    float area() const { return w * h; }
    const char *name() const { return "rect"; }
};
class Square : public Rect {
public:
    Square(float s) : Rect(s, s) {}
    const char *name() const { return "square"; }
};
int main() {
    Shape *s[2];
    s[0] = new Rect(2, 3);
    s[1] = new Square(4);
    for (int i = 0; i < 2; i++) s[i]->describe();
    Rect r(5, 6);
    Shape &ref = r;
    Square *sq = (Square *)s[1];
    printf("%g %g %s\\n", ref.area(), sq->Rect::area(), sq->Rect::name());
    delete s[0]; delete s[1];
    printf("\\n");
    return 0;
}
`);

// Which function a call means: exact over promotion over conversion over user-defined.
C('overload-resolution', `
#include <stdio.h>
static void f(int)           { printf("int "); }
static void f(unsigned)      { printf("unsigned "); }
static void f(char)          { printf("char "); }
static void f(double)        { printf("double "); }
static void f(const char *)  { printf("cstr "); }
static void f(void *)        { printf("ptr "); }
struct S { S(int) {} };
static void g(S)             { printf("S "); }
static void g(double)        { printf("double "); }
static void h(const int &)   { printf("cref "); }
static void h(int &)         { printf("ref "); }
static void k(long)          { printf("long "); }
static void k(float)         { printf("float "); }
int main() {
    short sh = 1; float fl = 1; int i = 0; const int ci = 0; char buf[4];
    f(1); f(1u); f('a'); f(1.5); f(fl); f(sh); f("x"); f(buf); f(&i);
    printf("\\n");
    g(1); g(1.5f); h(i); h(ci); h(3); k(1.0f); k(1L);
    printf("\\n");
    return 0;
}
`);

// A string class with every special member: copies, assignments and temporaries all counted.
C('string-class', `
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
static int live;
class Str {
    char *p;
    void set(const char *s) { p = (char *)malloc(strlen(s) + 1); strcpy(p, s); live++; }
public:
    Str() { set(""); }
    Str(const char *s) { set(s); }
    Str(const Str &o) { set(o.p); }
    ~Str() { free(p); live--; }
    Str &operator=(const Str &o) { if (this != &o) { free(p); live--; set(o.p); } return *this; }
    Str &operator+=(const Str &o) { char *n = (char *)malloc(strlen(p) + strlen(o.p) + 1); strcpy(n, p); strcat(n, o.p); free(p); p = n; return *this; }
    friend Str operator+(const Str &a, const Str &b) { Str r(a); r += b; return r; }
    friend bool operator==(const Str &a, const Str &b) { return !strcmp(a.p, b.p); }
    operator const char *() const { return p; }
    int length() const { return (int)strlen(p); }
};
static Str greet(Str who) { return Str("hello ") + who; }
int main() {
    {
        Str a("ab"), b = "cd", c;
        c = a + b + "ef";
        Str d = greet(c);
        printf("%s %s %d %d %d\\n", (const char *)c, (const char *)d, d.length(), c == Str("abcdef"), a == b);
        if (c) printf("live inside %d\\n", live);
        const char *raw = d;
        printf("%s\\n", raw);
    }
    printf("live after %d\\n", live);
    return 0;
}
`);

// Namespaces as ScummVM 0.6.1 uses them: Common, GUI and each engine's own, reopened across headers,
// with using-directives in its .cpp files and operators found through their operands' namespace.
C('namespaces', `
#include <stdio.h>
namespace Common {
int count = 3;
struct Point { int x, y; Point(int a, int b) : x(a), y(b) {} int sum() const; };
Point operator+(const Point &a, const Point &b) { return Point(a.x + b.x, a.y + b.y); }
int twice(int v) { return 2 * v; }
namespace Inner { int depth() { return 2; } }
}
namespace Common {
int Point::sum() const { return x + y + count; }
int twice(double v) { return (int)(v * 4); }
}
namespace Sky {
int twice(int v) { return 20 * v; }
class Logic { public: int run(int v); static int calls; };
int Logic::calls = 0;
}
int Sky::Logic::run(int v) { calls++; return twice(v) + Common::twice(v); }
namespace {
int hidden = 41;
int bump() { return ++hidden; }
}
namespace CI = Common::Inner;
using Common::Point;
int main() {
    Point p(1, 2), q(10, 20);
    Point r = p + q;
    Sky::Logic l;
    printf("%d %d %d %d\\n", r.x, r.y, r.sum(), l.run(1));
    {
        using namespace Common;
        printf("%d %d %d %d\\n", twice(5), twice(1.5), count, CI::depth());
    }
    int b = bump();
    printf("%d %d %d\\n", b, hidden, Sky::Logic::calls);
    return 0;
}
`);

// An array's element type and length deduced from a reference to it (14.8.2.4), the way Visual C++'s <stdio.h> writes
// vsprintf_s and the V2 synthesiser its delay lines': a string literal's, a member's, two dimensions; a pointer is not
// one; a plain T, const T & beside it; the length alone where the type is given.
C('array-reference-templates', `
#include <stdio.h>
template<typename T, int N> int count(T (&)[N]) { return N; }
template<typename T, int N> int bytes(const T (&a)[N]) { return sizeof a; }
template<int N> int length(const char (&)[N]) { return N; }
template<int R, int C> int area(int (&m)[R][C]) { m[R - 1][C - 1] = 7; return R * 100 + C; }
template<typename T> const char *which(T *) { return "pointer"; }
template<typename T, int N> const char *only(T (&)[N], int) { return "array"; }
template<typename T> const char *only(T, long) { return "other"; }
struct Delay { float *buf; int len; void set(float *b, int n) { buf = b; len = n; } template<int N> void init(float (&b)[N]) { set(b, N); } };
struct Chorus { float left[1309], right[37]; Delay a, b; void init() { a.init(left); b.init(right); } };
template<unsigned N> int fill(char (&to)[N], char c) { for (unsigned i = 0; i + 1 < N; i++) to[i] = c; to[N - 1] = 0; return N; }
int main() {
  int m[3][5]; short s[7]; const double d[4] = { 1, 2, 3, 4 }; char text[6]; char *p = text; static Chorus c;
  printf("%d %d %d %d\\n", count(s), count(m), bytes(d), bytes(s));
  printf("%d %d\\n", length("four"), length(""));
  printf("%d", area(m)); printf(" %d\\n", m[2][4]);
  printf("%s %s %s\\n", which(s), only(s, 0), only(p, 0L));
  c.init(); printf("%d %d %d\\n", c.a.len, c.b.len, c.b.buf == c.right);
  printf("%d %s\\n", fill(text, 'x'), text);
  return 0;
}
`);
// Function templates, value parameters, an explicit specialisation and a default argument, the way
// ScummVM 0.6.1 writes them: common/util.h's MIN/MAX/SWAP, the scalers' template<int bitFormat>
// over ColorMasks<565> and <555>, and Common::Map's comparator.
C('function-templates', `
#include <stdio.h>
template<typename T> inline T ABS(T x) { return (x >= 0) ? x : -x; }
template<typename T> inline T MIN(T a, T b) { return (a < b) ? a : b; }
template<typename T> inline void SWAP(T &a, T &b) { T tmp = a; a = b; b = tmp; }
int MIN(int a, int b) { return a < b ? a - 1000 : b - 1000; }
template<int bitFormat> struct ColorMasks { };
template<> struct ColorMasks<565> { enum { highBits = 0xF7DEF7DE, greenMask = 0x07E0 }; };
template<> struct ColorMasks<555> { enum { highBits = 0x7BDE7BDE, greenMask = 0x03E0 }; };
template<int bitFormat> static inline unsigned int HALF(unsigned int a) { return (a & ColorMasks<bitFormat>::highBits) >> 1; }
template<int bitFormat, int w1, int w2> static inline int MIX(int p, int q) { return (HALF<bitFormat>(p) * w1 + q * w2) / (w1 + w2); }
template<class T> struct Less { int operator()(const T &x, const T &y) const { return x < y ? -1 : y < x ? 1 : 0; } };
template<class K, class V, class C = Less<K> > struct Pair {
    K k; V v;
    int cmp(const K &o) const { C c; return c(k, o); }
};
template<class T> struct Box { T v; };
int main() {
    double d = -2.5;
    short s1 = 3, s2 = 7;
    printf("%d %g %d %d\\n", ABS(-4), ABS(d), MIN(s1, s2), MIN(3, 9));
    unsigned u1 = 5, u2 = 9;
    SWAP(u1, u2);
    const char *a = "a", *b = "b";
    SWAP(a, b);
    printf("%u %u %s %s %g\\n", u1, u2, a, b, MIN<double>(1, 0.5));
    printf("%x %x %d %d\\n", HALF<565>(0xffffffffu), HALF<555>(0xffffffffu), MIX<565, 1, 3>(64, 8), (int)ColorMasks<555>::greenMask);
    Pair<int, const char *> p; p.k = 4; p.v = "x";
    Box<Box<int> > bb; bb.v.v = 6;
    printf("%d %d %d %s %d\\n", p.cmp(3), p.cmp(4), p.cmp(5), p.v, bb.v.v);
    return 0;
}
`);

// Two polymorphic bases, as ScummVM's GUI has them (ButtonWidget : StaticTextWidget, CommandSender):
// the second base's table, the thunks that adjust `this`, and dynamic_cast down and across.
C('multiple-polymorphic-bases', `
#include <stdio.h>
struct Pad { int pad[3]; };
class CommandSender { public: int sent; CommandSender() : sent(0) {} virtual ~CommandSender() {} virtual int send(int c) { sent += c; return 1; } };
class Widget { public: int id; Widget(int i) : id(i) {} virtual ~Widget() {} virtual int draw() { return id; } virtual const char *kind() { return "widget"; } };
class Static : public Widget { public: Static(int i) : Widget(i) {} virtual int draw() { return 100 + id; } };
class Button : public Static, public CommandSender {
public:
    int pressed;
    Button(int i) : Static(i), pressed(0) {}
    ~Button() { printf("~Button %d\\n", id); }
    virtual int send(int c) { pressed += c; return 2; }
    virtual const char *kind() { return "button"; }
};
class Odd : public Pad, public Widget { public: Odd() : Widget(7) {} virtual int draw() { return pad[0] + id; } };
static int sendThrough(CommandSender *s, int c) { return s->send(c); }
int main() {
    Button *b = new Button(5);
    Widget *w = b;
    CommandSender *cs = b;
    int r = sendThrough(cs, 3);
    printf("%d %s %d %d %d\\n", w->draw(), w->kind(), r, b->pressed, cs->sent);
    Button *back = dynamic_cast<Button *>(cs);
    Static *st = dynamic_cast<Static *>(cs);
    CommandSender *across = dynamic_cast<CommandSender *>(w);
    Widget *plain = new Widget(1);
    printf("%d %d %d %d %d\\n", back == b, st == b, across == cs, dynamic_cast<Button *>(plain) == 0, dynamic_cast<Button *>((Widget *)0) == 0);
    Odd o; o.pad[0] = 30;
    Widget *ow = &o;
    printf("%d %d\\n", ow->draw(), dynamic_cast<Odd *>(ow) == &o);
    delete w;
    delete plain;
    return 0;
}
`);

// A handler called through a pointer CAST to another parameter list, as Doom 3's CPU_EASYARGS calls
// every script event's (gamesys/Class.cpp): kept as void (Base::*)(), called as (int, int) with the
// floats' bits in the ints -- cdecl lays both out alike, so the float handler reads its floats. A plain
// function pointer the same way, and an int, a pointer and a double among them.
C('easyargs-cast-call', `
#include <stdio.h>
#include <string.h>
class Base { public: virtual ~Base() {} int tag; };
typedef void (Base::*callback_t)();
class Mover : public Base {
public:
    void SetTime(float t) { printf("time %g tag %d\\n", t, tag); }
    void MoveDir(float angle, float distance) { printf("move %g %g tag %d\\n", angle, distance, tag); }
    void Lock(int n) { printf("lock %d\\n", n); }
};
static void dispatch(Base *self, callback_t cb, int n, int *data) {
    switch (n) {
    case 1: { typedef void (Base::*cb1)(const int); (self->*(cb1)cb)(data[0]); break; }
    case 2: { typedef void (Base::*cb2)(const int, const int); (self->*(cb2)cb)(data[0], data[1]); break; }
    }
}
static void mixed(unsigned char c, const char *s, double d, float f) { printf("mixed %u %s %g %g\\n", c, s, d, f); }
typedef void (*five_ints)(int, int, int, int, int);
int main() {
    Mover m; m.tag = 42;
    int d[2];
    *(float *)&d[0] = 5.0f;
    dispatch(&m, (callback_t)&Mover::SetTime, 1, d);
    *(float *)&d[0] = -1.0f; *(float *)&d[1] = 320.0f;
    dispatch(&m, (callback_t)&Mover::MoveDir, 2, d);
    d[0] = 2;
    dispatch(&m, (callback_t)&Mover::Lock, 1, d);
    double x = 0.375; float y = 2.5f; int w[2], z;
    memcpy(w, &x, 8); memcpy(&z, &y, 4);
    ((five_ints)mixed)(0x141, (int)(long)"slot", w[0], w[1], z);
    return 0;
}
`);

// Pointers to member functions, the way ScummVM 0.6.1 has them: Sky::Logic's static table of
// actions called through this->*, and the CRTP Debugger<T> that keeps its commands in a struct.
C('member-pointers', `
#include <stdio.h>
#include <string.h>
namespace Sky {
class Logic {
public:
    int steps;
    Logic() : steps(0) {}
    void nop() { steps += 1; }
    void walk() { steps += 10; }
    virtual void talk() { steps += 100; }
    virtual ~Logic() {}
    void run(int which);
};
class Chatty : public Logic { public: virtual void talk() { steps += 1000; } };
typedef void (Logic::*LogicTable)();
static const LogicTable logicTable[] = { &Logic::nop, &Logic::walk, &Logic::talk };
void Logic::run(int which) { (this->*logicTable[which])(); }
}
template <class T> class Debugger {
public:
    typedef int (T::*DebugProc)(int argc, const char **argv);
    struct DCmd { char name[16]; DebugProc function; };
    DCmd cmds[4]; int n;
    Debugger() : n(0) {}
    void reg(const char *name, DebugProc p) { strcpy(cmds[n].name, name); cmds[n].function = p; n++; }
    int run(const char *name, int argc) {
        for (int i = 0; i < n; i++) if (!strcmp(cmds[i].name, name)) return (((T *)this)->*cmds[i].function)(argc, 0);
        return -1;
    }
};
class SkyDebugger : public Debugger<SkyDebugger> {
public:
    int base;
    SkyDebugger() : base(40) { reg("exit", &SkyDebugger::cmdExit); reg("add", &SkyDebugger::cmdAdd); }
    int cmdExit(int argc, const char **argv) { return 0; }
    int cmdAdd(int argc, const char **argv) { return base + argc; }
};
int main() {
    Sky::Logic l; Sky::Chatty c;
    for (int i = 0; i < 3; i++) { l.run(i); c.run(i); }
    Sky::LogicTable none = 0, some = &Sky::Logic::walk;
    Sky::Logic *p = &c;
    (p->*some)();
    (c.*Sky::logicTable[2])();
    printf("%d %d %d %d\\n", l.steps, c.steps, none == 0, some != 0);
    SkyDebugger d;
    printf("%d %d %d\\n", d.run("add", 2), d.run("exit", 1), d.run("none", 0));
    return 0;
}
`);

// A declaration as a condition, as Sky::Logic::engine walks its list: `while (uint16 id = *logicList++)`.
C('condition-declarations', `
#include <stdio.h>
static unsigned short list[] = { 3, 0xffff, 7, 9, 0 };
int main() {
    unsigned short *p = list;
    int sum = 0, marks = 0;
    while (unsigned short id = *p++) { if (id == 0xffff) { marks++; continue; } sum += id; }
    if (int left = (int)(p - list)) printf("%d %d %d\\n", sum, marks, left);
    for (int i = 0; int sq = (3 - i) * (3 - i); i++) sum += sq;
    switch (int k = sum % 5) { case 0: printf("zero %d\\n", k); break; default: printf("k %d %d\\n", k, sum); }
    return 0;
}
`);

// File-scope aggregates that read other variables -- Sky's compact tables point at uint16 *left_table2,
// which C cannot take as a constant -- and a label followed by a declaration (Sky::Logic::script).
C('dynamic-aggregates', `
#include <stdio.h>
typedef unsigned short uint16;
struct Compact { uint16 logic; uint16 *getToTable; uint16 extra[2]; };
static uint16 junk1[4] = { 11, 22, 33, 44 };
uint16 *left_table2 = (uint16 *)(&junk1);
uint16 base = 5;
Compact left_exit = { 1, left_table2, { 7, 8 } };
Compact *const compacts[] = { &left_exit };
static const Compact table[2] = { { 2, &junk1[1], { 0, 0 } }, { 3, left_table2 + 2, { base, 9 } } };
int main() {
    int n = 0;
again:
    int k = n * 2;
    if (++n < 3) goto again;
    printf("%d %d %d %d\\n", compacts[0]->logic, compacts[0]->getToTable[1], left_exit.extra[1], k);
    printf("%d %d %d\\n", table[0].getToTable[0], table[1].getToTable[0], table[1].extra[0]);
    return 0;
}
`);

// Functions used before their definition is seen: Sky::Logic's table of member pointers above the
// functions, Common::String's virtual destructor defined below the vtable that needs it.
C('used-before-defined', `
#include <stdio.h>
class Str { public: int n; Str() : n(3) {} virtual ~Str(); virtual int len() const; };
class Logic { public: int acc; Logic() : acc(0) {} void a(); void b(); void run(int i); };
typedef void (Logic::*Fn)();
static const Fn table[] = { &Logic::a, &Logic::b };
static int helper(int x);
int twice(int x) { return helper(x) * 2; }
void Logic::run(int i) { (this->*table[i])(); }
void Logic::a() { acc += 1; }
void Logic::b() { acc += twice(5); }
static int helper(int x) { return x + 1; }
Str::~Str() { printf("~Str %d\\n", n); }
int Str::len() const { return n * 10; }
int main() {
    Logic l; l.run(0); l.run(1);
    Str *p = new Str();
    printf("%d %d\\n", l.acc, p->len());
    delete p;
    return 0;
}
`);

// Shapes of ScummVM's SCUMM engine: a ?: whose value is an object (ScummEngine's _gameName), an array
// sized by sizeof (player_v2.h's ChannelInfo), and byte ** to const byte *const * (script.cpp).
C('scumm-shapes', `
#include <stdio.h>
#include <string.h>
static int live = 0;
class Str {
public:
    char buf[32];
    Str(const char *s) { strcpy(buf, s); live++; }
    Str(const Str &o) { strcpy(buf, o.buf); live++; }
    ~Str() { live--; }
    Str &operator=(const Str &o) { strcpy(buf, o.buf); return *this; }
};
static Str get(int i) { return Str(i ? "config" : "other"); }
struct channel_data { unsigned short a, b, c, d; unsigned char e[6]; };
union ChannelInfo { channel_data d; unsigned short array[sizeof(channel_data) / 2]; };
typedef unsigned char byte;
int main() {
    {
        Str name("start");
        const char *base = 0, *fallback = "gamename";
        for (int i = 0; i < 2; i++) {
            name = i ? get(1) : base ? base : fallback;
            printf("%s ", name.buf);
        }
        Str other = (live > 0) ? get(0) : Str("none");
        printf("%s %d\\n", other.buf, (int)sizeof(ChannelInfo));
    }
    byte items[3] = { 7, 8, 9 };
    byte *ptrs[3] = { &items[0], &items[1], &items[2] };
    const byte *const *last = &ptrs[1];
    ChannelInfo ci; ci.d.a = 5;
    printf("%d %d live %d\\n", **last, ci.array[0], live);
    return 0;
}
`);

// Temporaries made in only one branch of ?:, && or ||: destroyed only when that branch ran. ScummEngine's
// _gameName = ConfMan.hasKey("basename") ? ConfMan.get("basename") : ... destroyed a String it never built.
C('conditional-temporaries', `
#include <stdio.h>
#include <string.h>
static int made = 0, gone = 0;
struct Str {
    char *p;
    Str(const char *s) { p = new char[strlen(s) + 1]; strcpy(p, s); made++; }
    Str(const Str &o) { p = new char[strlen(o.p) + 1]; strcpy(p, o.p); made++; }
    ~Str() { delete[] p; p = 0; gone++; }
};
static int has(const Str &k) { return k.p[0] == 'b'; }
static int len(const Str &s) { return (int)strlen(s.p); }
int main() {
    int total = 0;
    for (int i = 0; i < 4; i++) {
        total += (i & 1) ? len(Str("basename")) : 0;
        total += (i > 1 && has(Str("b"))) ? 10 : 0;
        total += (i == 0 || len(Str("xyz")) == 3) ? 100 : 0;
        Str name = has(Str(i & 2 ? "b" : "a")) ? Str("yes") : Str("no");
        printf("%s ", name.p);
    }
    printf("\\n%d %d %d\\n", total, made, gone);
    return 0;
}
`);

// Multi-character constants, folded as gcc folds them (each character shifts left by eight): SCUMM
// finds its resources by MKID('SMAP') in case labels, and a C++ front end that kept the first
// character alone matched none of them.
C('multichar-constants', `
#include <stdio.h>
#define MKID(a) (((a) >> 24) & 0xFF) | (((a) >> 8) & 0xFF00) | (((a) << 8) & 0xFF0000) | (((a) << 24) & 0xFF000000)
enum { RMIH = 'RMIH', TWO = 'ab', ONE = 'z', ESC = '\\n', QUOTE = '\\'', OCT = '\\101' };
static int kind(unsigned int tag) {
    switch (tag) {
    case MKID('SMAP'): return 1;
    case MKID('RMIH'): return 2;
    default: return 0;
    }
}
int main() {
    unsigned int smap = MKID('SMAP');
    printf("%x %x %d %d %d %d\\n", (unsigned)RMIH, (unsigned)TWO, ONE, ESC, QUOTE, OCT);
    printf("%d %d %d\\n", kind(smap), kind(MKID('RMIH')), kind(7));
    return 0;
}
`);

// ScummVM 0.10.0's common/util.h and common/func.h: two attributes after a declarator
// (`error(...) GCC_PRINTF(1, 2) NORETURN`), and mem_fun, two function templates that differ only by
// the `const` of the member function they take -- each deduced through `Result (T::*f)()`.
C('mem-fun', `
#include <stdio.h>
#include <stdlib.h>
void quit(const char *s, ...) __attribute__((format(printf, 1, 2))) __attribute__((__noreturn__));
void quit(const char *s, ...) { printf("%s\\n", s); exit(3); }
template<class Result, class T>
class MemFunc0 {
public:
    typedef Result (T::*FuncType)();
    MemFunc0(const FuncType &func) : _func(func) {}
    Result operator()(T *v) const { return (v->*_func)(); }
private:
    FuncType _func;
};
template<class Result, class T>
class ConstMemFunc0 {
public:
    typedef Result (T::*FuncType)() const;
    ConstMemFunc0(const FuncType &func) : _func(func) {}
    Result operator()(const T *v) const { return 100 + (v->*_func)(); }
private:
    FuncType _func;
};
template<class Result, class T>
inline MemFunc0<Result, T> mem_fun(Result (T::*f)()) { return MemFunc0<Result, T>(f); }
template<class Result, class T>
inline ConstMemFunc0<Result, T> mem_fun(Result (T::*f)() const) { return ConstMemFunc0<Result, T>(f); }
struct A {
    int v;
    int get() { return v; }
    int peek() const { return v + 1; }
};
struct B { short s; short twice() const { return (short)(s * 2); } };
int main() {
    A a; a.v = 41;
    B b; b.s = 7;
    printf("%d %d %d\\n", mem_fun(&A::get)(&a), mem_fun(&A::peek)(&a), mem_fun(&B::twice)(&b));
    quit("done");
}
`);

// #pragma pack in C++: ScummVM 0.10.0 packs its file structures between common/pack-start.h and
// pack-end.h. The lowering writes structs in another order than the source's, so each class carries
// the value in force where it is defined, and its struct is written under it.
C('pragma-pack', `
#include <stdio.h>
#define OFF(T, m) ((int)((char *)&((T *)16)->m - (char *)16))
// ScummVM 0.10.0 packs its file structures between common/pack-start.h and pack-end.h.
struct Loose { char c; int i; short s; };
#pragma pack(1)
struct Header { char tag[3]; unsigned int size; unsigned short count; };
struct Entry { unsigned char kind; int offset; Loose inner; };
#pragma pack()
struct After { char c; int i; };
#pragma pack(push, 2)
struct Two { char c; int i; double d; };
#pragma pack(pop)
template<class T> struct Cell { char c; T t; };
#pragma pack(1)
struct Rec : public Header { char more; int last; };
#pragma pack()
int main() {
#pragma mark - an unknown pragma in a function is passed over
    Header h; h.size = 7;
    printf("%d %d %d %d %d\\n", (int)sizeof(Loose), (int)sizeof(Header), (int)sizeof(Entry), (int)sizeof(After), (int)sizeof(Two));
    printf("%d %d %d %d\\n", OFF(Header, size), OFF(Entry, inner), OFF(Two, d), (int)sizeof(Cell<int>));
    printf("%d %d %u\\n", (int)sizeof(Rec), OFF(Rec, last), h.size);
    return 0;
}
`);

// Common::InSaveFile is handled by pointer alone where the engines read saves (thumbnail.cpp): a
// call of ReadStream's member goes through __b0.__vp0[0], which reads InSaveFile's struct, so that
// struct must be written although nothing here makes an InSaveFile.
C('virtual-base-by-pointer', `
#include <stdio.h>
struct Stream { virtual ~Stream() {} int err; Stream() : err(0) {} };
struct ReadStream : virtual Stream { virtual int readByte() = 0; int twice() { return readByte() * 2; } };
struct Tag { int t; Tag() : t(5) {} };
struct SeekableReadStream : virtual ReadStream { };
struct InSaveFile : SeekableReadStream { };
int load(InSaveFile *in);
int use(InSaveFile *in) { return in->twice(); }
int main() {
    printf("%d\\n", (int)sizeof(int));
    return 0;
}
`);

// The member templates of ScummVM 0.10.0: common/list.h's Node<T2> and Iterator<T2> inside List<T>
// and its insert<iterator2>; gui/debugger.h's DelegateDebuglet<T> inside a class template; kyra's
// and wiz's static member function templates with a value parameter, defined out of the class (the
// default from the declaration) and called with explicit arguments, also after '.'; infogrames'
// constructor template.
C('member-templates', `
#include <stdio.h>
template <class T>
class List {
public:
    struct NodeBase { NodeBase *_prev, *_next; };
    template <class T2>
    struct Node : public NodeBase {
        T2 _data;
        Node(const T2 &x) : _data(x) {}
    };
    template <class T2>
    class Iterator {
        friend class List<T>;
        NodeBase *_node;
        explicit Iterator(NodeBase *node) : _node(node) {}
    public:
        Iterator() : _node(0) {}
        Iterator<T2> &operator++() { if (_node) _node = _node->_next; return *this; }
        T2 &operator*() const { return static_cast<Node<T2> *>(_node)->_data; }
        bool operator!=(const Iterator<T2> &x) const { return _node != x._node; }
    };
    typedef Iterator<T> iterator;
    typedef Iterator<const T> const_iterator;
    NodeBase *_anchor;
    List() { _anchor = new NodeBase; _anchor->_prev = _anchor; _anchor->_next = _anchor; }
    ~List() { clear(); delete _anchor; }
    void insert(iterator pos, const T &element) {
        NodeBase *newNode = new Node<T>(element);
        newNode->_next = pos._node;
        newNode->_prev = pos._node->_prev;
        newNode->_prev->_next = newNode;
        newNode->_next->_prev = newNode;
    }
    template <typename iterator2>
    void insert(iterator pos, iterator2 first, iterator2 last) {
        for (; first != last; ++first)
            insert(pos, *first);
    }
    void push_back(const T &element) { insert(end(), element); }
    template <class U>
    T convertFirst(U scale) const { T first = static_cast<Node<T> *>(_anchor->_next)->_data; return (T)(first * scale); }
    void clear() {
        NodeBase *p = _anchor->_next;
        while (p != _anchor) { NodeBase *n = p->_next; delete static_cast<Node<T> *>(p); p = n; }
        _anchor->_prev = _anchor->_next = _anchor;
    }
    iterator begin() { return iterator(_anchor->_next); }
    iterator end() { return iterator(_anchor); }
    const_iterator begin() const { return const_iterator(_anchor->_next); }
    const_iterator end() const { return const_iterator(_anchor); }
};

template <class Owner>
class Debugger {
public:
    class Debuglet {
    public:
        virtual ~Debuglet() {}
        virtual bool operator()(int argc) = 0;
    };
    template <class T>
    class DelegateDebuglet : public Debuglet {
        typedef bool (T::*Method)(int argc);
        T *_delegate;
        const Method _method;
    public:
        DelegateDebuglet(T *delegate, Method method) : _delegate(delegate), _method(method) {}
        virtual bool operator()(int argc) { return (_delegate->*_method)(argc); }
    };
public:
    Debuglet *make(Owner *o, bool (Owner::*m)(int)) { return new DelegateDebuglet<Owner>(o, m); }
};
struct Console {
    int base;
    bool cmdBig(int argc) { return argc + base > 10; }
};

class Screen {
public:
    template<bool noXor> static void decode(unsigned char *dst, const unsigned char *src, int n);
    template<int type> static int pixel(int c, int pal = 3);
    void run(unsigned char *d, const unsigned char *s, bool x) { if (x) decode<true>(d, s, 4); else decode<false>(d, s, 4); }
};
template<bool noXor>
void Screen::decode(unsigned char *dst, const unsigned char *src, int n) {
    for (int i = 0; i < n; i++) dst[i] = noXor ? src[i] : (unsigned char)(dst[i] ^ src[i]);
}
template<int type>
int Screen::pixel(int c, int pal) { return type == 1 ? c + pal : type == 2 ? c * pal : c; }

class Instruments {
    int _sum;
    void init() { _sum = 0; }
    bool load(int n) { _sum += n * 10; return true; }
    bool load(const char *s) { while (*s) _sum += *s++; return true; }
public:
    Instruments() { init(); }
    template<typename T> Instruments(T ins) { init(); load(ins); }
    int sum() const { return _sum; }
};

int main() {
    List<int> l;
    l.push_back(3); l.push_back(4);
    int more[3] = { 7, 8, 9 };
    l.insert(l.end(), more, more + 3);
    int s = 0;
    for (List<int>::iterator it = l.begin(); it != l.end(); ++it) s = s * 10 + *it;
    const List<int> &cl = l;
    int c = 0;
    for (List<int>::const_iterator it = cl.begin(); it != cl.end(); ++it) c += *it;
    printf("list %d %d\\n", s, c);
    printf("convert %d %d\\n", l.convertFirst(2.5), (int)l.convertFirst(3));

    Console con; con.base = 8;
    Debugger<Console> dbg;
    Debugger<Console>::Debuglet *d1 = 0;
    (void)d1;
    printf("debuglet %d %d\\n", (int)(*dbg.make(&con, &Console::cmdBig))(1), (int)(*dbg.make(&con, &Console::cmdBig))(5));

    unsigned char a[4] = { 1, 2, 3, 4 }, b[4] = { 15, 15, 15, 15 };
    Screen sc;
    sc.run(b, a, false);
    printf("decode %d %d", b[0], b[3]);
    sc.run(b, a, true);
    printf(" %d %d\\n", b[0], b[3]);
    printf("pixel %d %d %d %d\\n", Screen::pixel<1>(5), Screen::pixel<2>(5, 4), Screen::pixel<0>(5), sc.pixel<2>(6));

    Instruments i0, i1(4), i2("AB");
    printf("instruments %d %d %d\\n", i0.sum(), i1.sum(), i2.sum());
    return 0;
}
`);

// More of ScummVM 0.10.0: an enumerator sized by sizeof (agos's intern.h, written as C text for the C
// compiler to fold); a nested class declared in its class and defined there or outside it (kyra's
// FilenameTable, scumm's ScummNESFile::Resource); members value-initialised by () (HashMap's _defaultVal).
C('scummvm010-types', `
#include <stdio.h>
struct Child { short type; Child *next; };
struct SubRoom : Child { short roomShort; short exits[6]; };
enum {
    SubRoom_SIZE = sizeof(SubRoom) - sizeof(short),
    SubRoom_NEXT,
    Child_SIZE = sizeof(Child)
};
class Resource {
public:
    struct FilenameTable;
    const FilenameTable *searchFile(int id) const;
    struct FilenameTable { int id; const char *name; };
    const FilenameTable *_table;
};
const Resource::FilenameTable *Resource::searchFile(int id) const { return _table[id].id == id ? &_table[id] : 0; }
class NESFile {
public:
    struct Resource;
    int extract(const Resource *res) const;
};
struct NESFile::Resource { int offset, length; };
int NESFile::extract(const Resource *res) const { return res->offset + res->length; }
template <class Key, class Val>
class Map {
    const Val _defaultVal;
    int _count;
    const char *_names[4];
public:
    Map() : _defaultVal(), _count(), _names() {}
    Val get() const { return _defaultVal; }
    int count() const { return _count + (_names[3] == 0); }
};
int main() {
    static const Resource::FilenameTable files[2] = { { 0, "a" }, { 1, "b" } };
    Resource r; r._table = files;
    NESFile n; NESFile::Resource res = { 10, 5 };
    Map<int, int> m; Map<int, const char *> m2;
    int sizes[SubRoom_NEXT - SubRoom_SIZE + 1];
    printf("%d %d %d %d\\n", (int)SubRoom_SIZE, (int)SubRoom_NEXT, (int)Child_SIZE, (int)sizeof(sizes));
    printf("%s %d %d %d %d\\n", r.searchFile(1)->name, n.extract(&res), m.get(), m.count(), m2.get() == 0);
    return 0;
}
`);

// Lookup and conversions ScummVM 0.10.0 needs: argument-dependent lookup of an unqualified call
// (enableSpecialDebugLevel); an ambiguous user conversion that only makes its candidate worse
// (registerDefault("cdrom", 0)); a mutable member written through const; false and -0 as null pointer
// constants; the address of a local const; the address of ++p, an lvalue in C++.
C('scummvm010-lookup', `
#include <stdio.h>
namespace Common {
class String {
    union {
        char _storage[8];
        struct { mutable int *_refCount; unsigned _capacity; } _extern;
    };
    const char *_s;
public:
    String(const char *s) : _s(s) { _extern._refCount = 0; }
    String(char c) : _s("c") { (void)c; _extern._refCount = 0; }
    const char *c_str() const { return _s; }
    void bump() const { static int n = 40; _extern._refCount = &n; }
    int refs() const { return _extern._refCount ? *_extern._refCount : -1; }
};
bool enableLevel(const String &option) { return option.c_str()[0] == 'g'; }
template<class T> int width(const T *) { return (int)sizeof(T); }
}
namespace Scumm {
struct Config {
    int which;
    void registerDefault(const char *, const Common::String &) { which = 1; }
    void registerDefault(const char *, const char *) { which = 2; }
    void registerDefault(const char *, int) { which = 3; }
    void registerDefault(const char *, bool) { which = 4; }
};
static void doOutput(const unsigned char *p, int n) { printf("out %d %d\\n", p[0], n); }
int run() {
    Config c;
    c.registerDefault("cdrom", 0); int a = c.which;
    c.registerDefault("enable_gs", false); int b = c.which;
    c.registerDefault("x", "y"); int d = c.which;
    Common::String s("gfx");
    s.bump();
    void *fd = 0;
    const unsigned char newline_character = 10;
    doOutput(&newline_character, 1);
    printf("%d %d %d adl %d %d refs %d null %d\\n", a, b, d, (int)enableLevel(s), width(&s), s.refs(), (int)(fd == false));
    const char *np = -0;
    const char *str = "-12";
    const char *&pick = (str[0] == '-') ? ++str : str;
    printf("minus-zero %d pre %s %c\\n", (int)(np == 0), pick, *str);
    return 0;
}
}
int main() { return Scumm::run(); }
`);

// Statics in ScummVM 0.10.0: partial ordering of function templates (touche's saveOrLoadCommonArray);
// saga's table of aggregates holding objects built by constructors; kyra's static local table of objects
// and an overloaded member's address picked by its target type; gob's static local whose initialiser
// reads the object, run the first time control passes it.
C('scummvm010-statics', `
#include <stdio.h>
#include <string.h>
// touche: partial ordering of function templates.
struct WriteStream { int n; void put(int v) { n = n * 10 + v; } };
struct ReadStream { int n; };
template <class T> struct Array { T items[2]; };
template <class S, class A> static int saveArray(S &s, A &array);
template <class A> static int saveArray(WriteStream &s, A &array) { s.put(array.items[0]); s.put(array.items[1]); return 1; }
template <class A> static int saveArray(ReadStream &, A &) { return 2; }
template <class S> static int saveOne(S &, int) { return 3; }
template <class S, class T> static int saveOne(S &, T *) { return 4; }

// saga: a static table of aggregates holding objects built by their constructors.
struct Point { short x, y; Point() : x(9), y(9) {} Point(short a, short b) : x(a), y(b) {} };
struct PathDirectionData { int direction; Point coord; };
static const PathDirectionData pathLUT[2][2] = {
    { { 0, Point(0, -1) }, { 7, Point(-1, -1) } },
    { { 1, Point(1, 0) }, { 4, Point(1, -1) } },
};

// kyra: a static local table of objects with constructors; an overloaded member's address chosen by
// the type it is stored as; gob: a static local whose initialiser reads the object.
struct Engine;
struct Opcode {
    typedef int (Engine::*Proc)(int);
    Engine *e; Proc p;
    Opcode(Engine *engine, Proc proc) : e(engine), p(proc) {}
    int call(int a) const;
};
struct Engine {
    char saves[2][12];
    int base;
    int magic(int a) { return a + base; }
    int twice(int a) { return a * 2 + base; }
    int load(int id, int &n) { n = id; return 1; }
    bool load(const char *f, void *&p, int &size) { p = 0; size = (int)strlen(f); return true; }
    typedef bool (Engine::*LoadFunc)(const char *, void *&, int &);
    struct FileType { int type; LoadFunc load; };
    int run(int k) {
        static const Opcode table[] = { Opcode(this, &Engine::magic), Opcode(this, &Engine::twice) };
        return table[k].call(5);
    }
    const char *slot(int s) {
        static char *slotBase = saves[0] + strlen(saves[0]) - 2;
        slotBase[0] = (char)('0' + s);
        return saves[0];
    }
};
int Opcode::call(int a) const { return (e->*p)(a); }
static const Engine::FileType fileTypes[] = { { 1, &Engine::load } };

int main() {
    WriteStream w = { 0 }; ReadStream r = { 0 };
    Array<int> arr = { { 3, 4 } };
    int x = 0;
    int o1 = saveArray(w, arr);
    printf("order %d %d %d %d %d\\n", o1, w.n, saveArray(r, arr), saveOne(w, 1), saveOne(w, &x));
    printf("lut %d %d %d %d\\n", pathLUT[0][1].direction, pathLUT[0][1].coord.x, pathLUT[1][0].coord.x, pathLUT[1][1].coord.y);
    Engine e; e.base = 100;
    strcpy(e.saves[0], "game.s00");
    int a = e.run(0), b = e.run(1);
    e.base = 1000;
    int c = e.run(0);
    void *p; int size;
    bool ok = (e.*fileTypes[0].load)("abcdef", p, size);
    const char *s1 = e.slot(3);
    printf("kyra %d %d %d load %d %d gob %s\\n", a, b, c, (int)ok, size, s1);
    return 0;
}
`);

// scumm's BaseScummFile declares read() pure again over File's, which overrides ReadStream's in a
// virtual base: BaseScummFile's table for that base has an empty slot, not a thunk to a function nobody
// defines (the option checks below hold the program to having no unresolved name).
C('virtual-base-pure', `
#include <stdio.h>
struct ReadStream { virtual ~ReadStream() {} virtual unsigned read(void *, unsigned) = 0; int ok() { char c; return read(&c, 1) == 1; } };
struct SeekableReadStream : virtual ReadStream { virtual unsigned pos() const = 0; };
struct File : SeekableReadStream { unsigned _pos; File() : _pos(0) {} unsigned read(void *, unsigned n) { _pos += n; return n; } unsigned pos() const { return _pos; } };
struct BaseScummFile : File {
    virtual unsigned read(void *dataPtr, unsigned dataSize) = 0;
};
struct ScummFile : BaseScummFile {
    unsigned read(void *d, unsigned n) { return File::read(d, n) * 2; }
};
int main() {
    ScummFile f;
    ReadStream *r = &f;
    char b[4];
    unsigned got = r->read(b, 3);
    unsigned at = f.pos();
    int ok = r->ok();
    printf("%u %u %d\\n", got, at, ok);
    return 0;
}
`);

// Kyra declares `static const char *_soundFiles[];` and counts it where it is defined:
// `const int KyraEngine::_soundFilesCount = ARRAYSIZE(KyraEngine::_soundFiles);`. The definition
// completes the array, as it does an extern one; its size read from the declaration was 0.
C('static-member-array-size', `
#include <stdio.h>
#define ARRAYSIZE(x) ((int)(sizeof(x) / sizeof(x[0])))
enum { LANGUAGES = 2 };
struct K { static const char *files[]; static int ints[]; static const char text[]; static const char *names[LANGUAGES][2]; static const int count; };
const char *K::files[] = { "INTRO", "KYRA1A", "KYRA1B" };
int K::ints[] = { 1, 2, 3, 4, 5 };
const char K::text[] = "kyrandia";
const char *K::names[][2] = { { "a", "b" }, { "c", "d" } };
const int K::count = ARRAYSIZE(K::files);
int main() {
    printf("%d %d %d %d %d %s\\n", K::count, (int)sizeof(K::ints), (int)sizeof(K::text), ARRAYSIZE(K::names), (int)sizeof(K::names), K::files[K::count - 1]);
    return 0;
}
`);

// Exceptions, as Chromium B.S.U. throws one (a string literal, when its font fails to load) and catches
// it: by the C++98 rule a string literal is thrown as const char *, which catch (char *) does NOT take
// -- the first block prints "caught by ..." under g++, and would print the other line under a matching
// that ignored const. Then throws through calls, a return out of a try (its handler must come off the
// stack before the next throw), a rethrow, and continue out of a handler.
C('exceptions', `
#include <cstdio>
#include <cstdlib>

static int depth3(int v) { if (v > 2) throw v * 10; return v; }
static int depth2(int v) { return depth3(v) + 1; }

static int early(int v) {
  try {
    if (v) return 7;          // leaves the try: its handler must come off the stack
  } catch (int e) { return -1; }
  return 8;
}

static void rethrower() {
  try { throw 5; }
  catch (int e) { printf("inner caught %d, rethrowing\\n", e); throw; }
}

int main() {
  // A string literal is a const char *: catch (char *) does not take it, catch (...) does.
  try { throw "literal"; }
  catch (char *s) { printf("char*: %s\\n", s); }
  catch (...) { printf("caught by ...\\n"); }

  try { throw "literal"; }
  catch (const char *s) { printf("const char*: %s\\n", s); }

  try { throw 42; }
  catch (long l) { printf("long %ld\\n", l); }
  catch (int i) { printf("int %d\\n", i); }

  for (int v = 0; v < 5; v++) {
    try { printf("depth2(%d) = %d\\n", v, depth2(v)); }
    catch (int e) { printf("depth3 threw %d\\n", e); }
  }

  printf("early: %d %d\\n", early(1), early(0));
  try { throw 3.5; }
  catch (double d) { printf("double %g after early returns\\n", d); }

  try { rethrower(); }
  catch (int e) { printf("outer caught %d\\n", e); }

  int count = 0;
  for (int i = 0; i < 4; i++) {
    try { if (i % 2) throw i; count += 100; }
    catch (int e) { count += e; continue; }
    count += 1000;
  }
  printf("count %d\\n", count);
  return 0;
}
`);

// The shapes a try lowered to a JS try/catch (emit.js 'if') must keep exact: a try inside a try, the
// inner handler rethrowing to the outer one; a throw that crosses a frame with a try of its own that does
// not match; a try at every level of a recursion, the throw taken by the level it names; break and
// continue out of a try and out of a handler; a local written in the try and read in the handler; and a
// function whose two tries sit one after the other. (The destructors of objects a throw passes are not
// run, before or after this lowering: sema-stmt.js says so.)
C('exceptions-nested', `
#include <cstdio>
#include <csetjmp>

static int passthrough(int v) {
  try { if (v < 0) throw 1.5; if (v > 3) throw v; return v * 2; }
  catch (double d) { printf("passthrough took %g\\n", d); return -1; }
}

static int recurse(int level, int target) {
  try {
    if (level == 0) throw target;
    return recurse(level - 1, target) + 1;
  } catch (int e) {
    if (e != level) throw;          // not this level's: keep going up
    printf("level %d took it\\n", level);
    return 100 * level;
  }
}

static char *firstBuf, *lastBuf;
static int bigFrame(int v) {
  volatile char buf[16384];
  lastBuf = (char *)buf; if (!firstBuf) firstBuf = lastBuf;
  buf[v & 16383] = (char)v;
  if (v & 1) throw v;
  return buf[v & 16383] & 3;
}

static jmp_buf jb;
static void jumper() { longjmp(jb, 1); }
static void withTry() {
  try { jumper(); }
  catch (...) { printf("wrong: the try took a longjmp\\n"); }
}

static int twoTries(int v) {
  int r = 0;
  try { if (v & 1) throw 1; r += 10; } catch (int) { r += 1; }
  try { if (v & 2) throw 2; r += 20; } catch (int) { r += 2; }
  return r;
}

int main() {
  try {
    try { throw 7; }
    catch (int e) { printf("inner %d\\n", e); throw e + 1; }
  } catch (int e) { printf("outer %d\\n", e); }

  try {
    try { throw 'x'; }
    catch (int e) { printf("wrong: int\\n"); }
    printf("wrong: after inner\\n");
  } catch (char c) { printf("outer char %c\\n", c); }

  for (int v = -1; v < 6; v++) {
    try { printf("passthrough(%d) = %d\\n", v, passthrough(v)); }
    catch (int e) { printf("main took %d\\n", e); }
  }

  for (int t = 0; t < 4; t++) printf("recurse(3, %d) = %d\\n", t, recurse(3, t));
  try { recurse(3, 9); } catch (int e) { printf("nobody took %d\\n", e); }

  int seen = 0, total = 0;
  for (int i = 0; i < 10; i++) {
    try {
      seen = i;
      if (i == 7) break;
      if (i % 3 == 0) throw i;
      total += i;
    } catch (int e) {
      if (e == 6) continue;
      total += 1000 * (seen == e);
    }
    total += 1;
  }
  printf("seen %d total %d\\n", seen, total);

  for (int v = 0; v < 4; v++) printf("twoTries(%d) = %d\\n", v, twoTries(v));

  // Thrown from a frame of 16 KB, 4000 times: the handler must give that frame's stack back each time.
  long sum = 0;
  for (int i = 0; i < 4000; i++) {
    try { sum += bigFrame(i); } catch (int e) { sum += e & 7; }
  }
  printf("bigFrame sum %ld, its frame %s\\n", sum, firstBuf == lastBuf ? "where it was" : "MOVED");

  // A C longjmp through a frame with a try: not an exception, not this try's to take. Last, because
  // the try's handler stays on the runtime's handler stack (as it did with setjmp).
  if (setjmp(jb) == 0) { withTry(); printf("wrong: withTry returned\\n"); }
  else printf("longjmp passed the try\\n");
  return 0;
}
`);

// The part of <string> and <sstream> Chromium B.S.U.'s Audio.cpp uses to build an amixer command.
C('string-sstream', `
#include <cstdio>
#include <cmath>
#include <sstream>
#include <string>
using namespace std;
int main() {
  stringstream v; v << (int)floor(100 * 0.73); v << "x" << 42;
  string c = "amixer set CD ";
  c += v.str();
  c += "% unmute";
  string d = c; d += "!";
  printf("%s|%s|%u\\n", c.c_str(), d.c_str(), (unsigned)d.size());
  return 0;
}
`);

// What Cube (2005) needed of the language, each as its tools.h and its game code write it: placement
// new into a pool's memory and the explicit destructor calls that go with it -- a pseudo-destructor
// when the element is an int; a member function hiding a typedef of its name (pool::string beside
// `typedef char string[260]`); a variable named as its type (`mitem &mitem = ...`); an array of
// structs from a flat list (brace elision); an assignment used as an lvalue through ?:, to a name
// and to a reference a call returned.
C('cube-shapes', `
#include <stdio.h>
#include <stdlib.h>
#include <new>
typedef char string[260];
static int live = 0;
struct Tracked { int v; Tracked(int x) : v(x) { live++; } Tracked(const Tracked &o) : v(o.v + 100) { live++; } ~Tracked() { live--; } };
template <class T> struct vec {
    T *buf; int len;
    vec() : buf((T *)malloc(8 * sizeof(T))), len(0) {}
    T &add(const T &x) { new (&buf[len]) T(x); return buf[len++]; }
    void setsize(int i) { for (; len > i; len--) buf[len - 1].~T(); }
    T &operator[](int i) { return buf[i]; }
};
struct pool {
    char store[64];
    char *string(const char *s, int l) { for (int i = 0; i < l; i++) store[i] = s[i]; store[l] = 0; return store; }
    char *string(const char *s) { int l = 0; while (s[l]) l++; return string(s, l); }
};
struct mitem { const char *text; int n; };
struct itemstat { int add, max, sound; } itemstats[] = { 10, 50, 1, 20, 100, 2, 5, 25, 3 };
struct nested { int a; struct { int b, c; } in; int d[2]; } nests[] = { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 };
int *slot() { static int *p = 0; static int v = 41; return p ? p : (p = &v); }
vec<int *> ptrs;
int *&at(int i) { return ptrs[i]; }
int main() {
    vec<Tracked> ts;
    ts.add(Tracked(1)); ts.add(Tracked(2));
    printf("%d %d %d\\n", ts[0].v, ts[1].v, live);
    ts.setsize(0);
    printf("%d\\n", live);
    vec<int> is; is.add(5); is.add(6); is.setsize(1);
    printf("%d %d\\n", is.len, is[0]);
    pool pl; string s = "hidden";
    printf("%s %d\\n", pl.string(s), (int)sizeof(string));
    mitem items[1] = { { "x", 3 } };
    mitem &mitem = items[0];
    mitem.n += 1;
    printf("%s %d\\n", mitem.text, mitem.n);
    printf("%d %d %d %d\\n", (int)(sizeof(itemstats) / sizeof(itemstats[0])), itemstats[1].max, itemstats[2].sound, (int)(sizeof(nests) / sizeof(nests[0])));
    printf("%d %d %d %d\\n", nests[0].in.c, nests[0].d[1], nests[1].a, nests[1].in.b);
    printf("%d %d\\n", *slot(), slot() == slot());
    static int w = 9;
    ptrs.add(0);
    int *got = at(0) ? at(0) : (at(0) = &w);
    printf("%d %d\\n", *got, at(0) == &w);
    return 0;
}
`);

// A class whose objects point into themselves, as ScummVM 0.10.0's Common::String does with its
// small-string storage, is never moved by copying its bytes: built where it will live, returned
// through a hidden pointer, passed by value by invisible reference -- every copy g++ makes or elides
// printed, through plain calls, returns (by name too), conversions, new, function pointers, pointers
// to members (virtual ones too) and a second base's thunk.
C('pinned-objects', `
#include <stdio.h>
#include <string.h>
static int made = 0;
struct S {
    static const unsigned CAP = 12;
    char buf[CAP];
    char *p;
    int id;
    S(const char *s) : p(buf), id(++made) { memset(buf, 0, CAP); strcpy(buf, s); printf("ctor %d %s\\n", id, buf); }
    S(const S &o) : p(buf), id(++made) { strcpy(buf, o.p); printf("copy %d<-%d %s\\n", id, o.id, buf); }
    ~S() { printf("dtor %d %s %s\\n", id, buf, p == buf ? "ok" : "MOVED"); }
    S &operator=(const S &o) { strcpy(buf, o.p); printf("assign %d<-%d\\n", id, o.id); return *this; }
    bool ok() const { return p == buf; }
};
static S make(const char *s) { return S(s); }
static S named(const char *s) { S x(s); x.buf[0] = 'N'; return x; }
static S pick(bool first) { S a("a"), b("b"); if (first) return a; return b; }
static S chain() { return make("c"); }
static S fromBuf(int n) { char buf[16]; buf[0] = 'b'; buf[1] = (char)('0' + n); buf[2] = 0; return buf; }
static int take(S s) { return s.ok() ? s.id : -1; }
static S operator+(const S &a, const S &b) { S t(a.p); strcat(t.buf, b.p); return t; }
struct Holder { S s; int n; Holder() : s("h"), n(1) {} S get() const { return s; } };
struct Wrap { S inner; Wrap(const S &x) : inner(x) {} };
struct Base0 { int z; Base0() : z(0) {} virtual ~Base0() {} };
struct Maker { virtual ~Maker() {} virtual S build(S seed) const { S r(seed.p); r.buf[0] = 'B'; return r; } };
struct Both : Base0, Maker { S build(S seed) const { return seed + S("+"); } };
typedef S (*MakeFn)(const char *);
typedef S (Maker::*BuildFn)(S) const;
struct Plugin { const char *name; MakeFn make; };
static const Plugin plugins[] = { { "make", make }, { "named", named } };

int main() {
    S a = make("x");
    S b = named("y");
    S c = pick(true);
    S d = chain();
    printf("take %d\\n", take(a));
    printf("take %d\\n", take(make("z")));
    S e = a + b;
    S f = S("w");
    S g(make("v"));
    a = make("q");
    Holder h;
    S i = h.get();
    Wrap w(make("u"));
    S *heap = new S(make("n"));
    S fb = fromBuf(7);
    printf("buf %s %d\\n", fb.buf, fb.ok());
    MakeFn fp = make;
    S j = fp("fp");
    S k = plugins[1].make("pl");
    Both both; Maker *mk = &both; Maker base;
    BuildFn bf = &Maker::build;
    S l = (base.*bf)(S("m"));
    S m = (mk->*bf)(S("v"));
    S o = mk->build(j);
    printf("ptr %s %s %s %s %s %d\\n", j.buf, k.buf, l.buf, m.buf, o.buf, j.ok() && k.ok() && l.ok() && m.ok() && o.ok());
    printf("ok %d %d %d %d %d %d %d %d %d %d %d\\n", a.ok(), b.ok(), c.ok(), d.ok(), e.ok(), f.ok(), g.ok(), i.ok(), w.inner.ok(), heap->ok(), h.s.ok());
    printf("%s %s %s %s %s %s %s %s\\n", a.buf, b.buf, c.buf, d.buf, e.buf, f.buf, g.buf, heap->buf);
    delete heap;
    return 0;
}
`);

// Virtual bases, on the shape of ScummVM 0.10.0's common/stream.h: Stream virtual under ReadStream and
// WriteStream, a File reaching it by both, a stream two virtual levels down. One Stream however many
// paths; virtual calls through each base; construction and destruction in the order C++ gives them.
C('virtual-bases-streams', `
#include <stdio.h>
static int seq = 0;
class Stream {
public:
    int errs;
    Stream() : errs(0) { printf("%d Stream()\\n", ++seq); }
    Stream(int e) : errs(e) { printf("%d Stream(%d)\\n", ++seq, e); }
    virtual ~Stream() { printf("%d ~Stream %d\\n", ++seq, errs); }
    virtual bool ioFailed() const { return errs != 0; }
    virtual void clearIOFailed() { errs = 0; }
    int count() const { return errs * 10; }
};
class WriteStream : virtual public Stream {
public:
    int written;
    WriteStream() : written(0) { printf("%d WriteStream()\\n", ++seq); }
    ~WriteStream() { printf("%d ~WriteStream %d\\n", ++seq, written); }
    virtual unsigned write(const void *, unsigned n) = 0;
    void writeByte(char c) { write(&c, 1); }
};
class ReadStream : virtual public Stream {
public:
    ReadStream() { printf("%d ReadStream()\\n", ++seq); }
    ~ReadStream() { printf("%d ~ReadStream\\n", ++seq); }
    virtual unsigned read(void *, unsigned n) = 0;
    virtual bool eos() const = 0;
    int readByte() { char c = 0; return read(&c, 1) ? c : -1; }
};
class SeekableReadStream : virtual public ReadStream {
public:
    SeekableReadStream() { printf("%d SeekableReadStream()\\n", ++seq); }
    virtual unsigned pos() const = 0;
    virtual void seek(int off) = 0;
};
class MemoryStream : public SeekableReadStream {
    const char *_p; unsigned _n, _pos;
public:
    MemoryStream(const char *p, unsigned n) : _p(p), _n(n), _pos(0) { printf("%d MemoryStream(%u)\\n", ++seq, n); }
    ~MemoryStream() { printf("%d ~MemoryStream\\n", ++seq); }
    unsigned read(void *d, unsigned n) { unsigned k = 0; while (k < n && _pos < _n) ((char *)d)[k++] = _p[_pos++]; if (k < n) errs = 1; return k; }
    bool eos() const { return _pos >= _n; }
    unsigned pos() const { return _pos; }
    void seek(int off) { _pos = off; }
};
class File : public SeekableReadStream, public WriteStream {
    char _buf[16]; unsigned _len, _pos;
public:
    File() : Stream(7), _len(0), _pos(0) { printf("%d File()\\n", ++seq); }
    ~File() { printf("%d ~File %u\\n", ++seq, _len); }
    unsigned read(void *d, unsigned n) { unsigned k = 0; while (k < n && _pos < _len) ((char *)d)[k++] = _buf[_pos++]; return k; }
    unsigned write(const void *s, unsigned n) { unsigned k = 0; while (k < n && _len < 16) _buf[_len++] = ((const char *)s)[k++]; written += k; return k; }
    bool eos() const { return _pos >= _len; }
    unsigned pos() const { return _pos; }
    void seek(int off) { _pos = off; }
    bool ioFailed() const { return errs > 5; }
};
static int drain(ReadStream &r) { int s = 0, c; while ((c = r.readByte()) >= 0) s += c; return s; }
static bool failed(Stream *s) { return s->ioFailed(); }
int main() {
    {
        MemoryStream m("abc", 3);
        int d = drain(m);
        printf("drain %d eos %d failed %d count %d\\n", d, m.eos(), failed(&m), m.count());
        m.clearIOFailed();
        SeekableReadStream *s = &m;
        s->seek(1);
        int c = s->readByte();
        printf("pos %u read %d\\n", s->pos(), c);
    }
    {
        File f;
        WriteStream *w = &f;
        w->writeByte('x'); w->writeByte('y');
        ReadStream *r = &f;
        Stream *a = w, *b = r;
        printf("same %d failed %d %d errs %d\\n", a == b, failed(&f), failed(w), b->errs);
        int c1 = r->readByte(); int c2 = r->readByte(); int c3 = r->readByte();
        printf("read %d %d %d\\n", c1, c2, c3);
        f.clearIOFailed();
        printf("failed %d written %d\\n", a->ioFailed(), f.written);
    }
    Stream *heap = new File;
    heap->errs = 9;
    printf("heap failed %d\\n", heap->ioFailed());
    delete heap;
    return 0;
}
`);

// The rules a virtual base brings: only the most derived class's initialiser builds it, the others'
// are skipped; the final overrider may come from a sibling path (dominance); dynamic_cast down from it and
// across; implicit copy and assignment; a virtual base with no virtual function; a class template, an
// array and a member of such classes.
C('virtual-bases-rules', `
#include <stdio.h>
// Only the most derived class's initialiser builds a virtual base; the others' are skipped.
struct V { int v; V() : v(-1) { printf("V()\\n"); } V(int x) : v(x) { printf("V(%d)\\n", x); } };
struct B : virtual V { B() : V(1) { printf("B v=%d\\n", v); } };
struct D : B { D() : V(2) { printf("D v=%d\\n", v); } };
struct D2 : B { D2() { printf("D2 v=%d\\n", v); } };

// Dominance: B1 overrides f, C1 calls it, and in E the call from C1 reaches B1's.
struct A { int tag; A() : tag(10) {} virtual ~A() {} virtual int f() { return tag; } virtual int h() { return 1; } };
struct B1 : virtual A { int f() { return tag + 100; } };
struct C1 : virtual A { int g() { return f() * 2; } int h() { return 7; } };
struct E : B1, C1 { int k; E() : k(3) {} };

// A virtual base with no virtual function, data only; and one reached through two levels.
struct P { int x, y; P() : x(4), y(5) {} };
struct Q : virtual P { int q; Q() : q(6) {} int sum() const { return x + y + q; } };
struct R : virtual Q { int r; R() : r(7) {} int all() const { return sum() + r + x; } };
struct S : R, virtual P { int s; S() : s(8) {} };

// Copies and assignment, implicit.
struct W : virtual V { int w; W() : V(30), w(31) {} };
struct X : W { int xx; X() : xx(32) {} };

// A class template with a virtual base, and an array and a member of such classes.
template<class T> struct Box : virtual V { T t; Box() : V(50), t(51) {} T get() const { return t + (T)v; } };
struct Holder { X member; X arr[2]; int n; Holder() : n(2) {} };

static int viaC(C1 *c) { return c->g(); }
static int viaA(A *a) { return a->f() + a->h(); }

int main() {
    { D d; D2 d2; printf("%d %d\\n", d.v, d2.v); }
    {
        E e;
        A *a = &e; C1 *c = &e; B1 *b = &e;
        printf("viaC %d viaA %d b->f %d e.f %d\\n", viaC(c), viaA(a), b->f(), e.f());
        E *back = dynamic_cast<E *>(a);
        C1 *cross = dynamic_cast<C1 *>(b);
        B1 *none = dynamic_cast<B1 *>((A *)0);
        printf("dyn %d %d %d %d\\n", back == &e, cross == c, none == 0, dynamic_cast<B1 *>(c) == b);
        A *heap = new E;
        printf("heap %d\\n", heap->f());
        delete heap;
    }
    {
        S s;
        R *r = &s; Q *q = &s; P *p = &s;
        printf("S %d %d %d %d %d\\n", s.all(), r->all(), q->sum(), p->x, (int)((P *)q == p));
        p->x = 40;
        printf("S %d %d\\n", s.all(), q->sum());
    }
    {
        X a; a.v = 33; a.w = 34; a.xx = 35;
        X b(a);
        printf("copy %d %d %d\\n", b.v, b.w, b.xx);
        X c; c = a;
        V *pv = &c;
        printf("assign %d %d %d %d\\n", c.v, c.w, c.xx, pv->v);
        a.v = 1;
        printf("apart %d %d\\n", b.v, c.v);
    }
    {
        Box<int> bi; Box<short> bs;
        printf("box %d %d\\n", bi.get(), (int)bs.get());
        Holder h;
        h.arr[1].v = 77;
        V *pv = &h.arr[1];
        printf("holder %d %d %d %d\\n", h.member.v, h.arr[0].v, pv->v, h.n);
    }
    return 0;
}
`);

// More of ScummVM 0.10.0: common/func.h declares `template <typename T> struct Hash;` and only
// specialises it; Queen declares `class Graphics;` inside namespace Queen while a namespace Graphics
// exists outside; mt32's freeverb.h initialises one const float from another.
C('scummvm010-shapes', `
#include <stdio.h>
namespace Common {
template<class Arg, class Result> struct UnaryFunction { typedef Arg ArgumentType; typedef Result ResultType; };
template <typename T> struct Hash;
template <> struct Hash<char> : public UnaryFunction<char, unsigned> {
    unsigned operator()(char val) const { return (unsigned)val * 3; }
};
template <> struct Hash<int> : public UnaryFunction<int, unsigned> {
    unsigned operator()(int val) const { return (unsigned)val + 1000; }
};
}
namespace Graphics { struct Surface { int w; }; }
namespace Queen {
class Graphics;
class Engine {
public:
    Graphics *graphics() const { return _graphics; }
    Graphics *_graphics;
};
class Graphics { public: int n; };
}
const float scalewet = 3;
const float initialwet = 1 / scalewet;
static float later = initialwet * 2;
const int stereospread = 23;
const int combtuningR1 = 1116 + stereospread;
static int combs[] = { combtuningR1, combtuningR1 * 2 };
int main() {
    Common::Hash<char> h; Common::Hash<int> hi;
    Queen::Graphics g; g.n = 5;
    Queen::Engine e; e._graphics = &g;
    Graphics::Surface s; s.w = 2;
    printf("%u %u %d %d %d %d\\n", h('a'), hi(7), e.graphics()->n, s.w, (int)(initialwet * 300), (int)(later * 300));
    printf("%d %d %d\\n", combtuningR1, combs[0], combs[1]);
    return 0;
}
`);

// Grid::_area is `Area (*_area)[MAX_AREAS_NUMBER]`, and Grid was lowered before Area: the C struct
// held a pointer to an array of a struct not yet defined, its rows 0 bytes apart, and every room
// read the last room's walk areas (FOTAQ diverged from frame 606 of a scripted run).
C('member-ptr-to-array', `
#include <stdio.h>
struct Box { short x1, y1, x2, y2; };
struct Area { short mapNeighbours; Box box; short bottomScaleFactor; };
class Grid {
public:
    Grid(int rooms);
    Area *area(int r, int n) const;
    Area (*_area)[11];
};
Grid::Grid(int rooms) { _area = new Area[rooms + 1][11]; }
Area *Grid::area(int r, int n) const { return &_area[r][n]; }
int main() {
    Grid g(3);
    for (int r = 0; r <= 3; r++) for (int n = 0; n < 11; n++) g._area[r][n].box.x1 = (short)(r * 100 + n);
    printf("%d %d %d %d\\n", g._area[1][1].box.x1, g._area[2][1].box.x1, g.area(3, 10)->box.x1, g.area(2, 5)->box.x1);
    printf("%d\\n", (int)((char *)g.area(1, 0) - (char *)g.area(0, 0)));
    return 0;
}
`);

// Shapes of ScummVM's Queen engine: new of arrays of a class with a constructor (Grid's
// new Area[n][MAX_AREAS_NUMBER]), an enumerator promoting to int over bool (registerDefault), and a
// static member defined with an enumerator of its class as its size (Input::_commandKeys).
C('queen-shapes', `
#include <stdio.h>
static int made = 0, gone = 0;
struct Box { short x1, y1; Box() : x1(1), y1(2) { made++; } ~Box() { gone++; } };
struct Area { short n; Box box; int sum() const { return n + box.x1 + box.y1; } };
enum { MAX_AREAS = 3 };
class Logic { public: enum { DEFAULT_TALK_SPEED = 7 * 3, COUNT = 4 }; static const char *keys[COUNT]; };
const char *Logic::keys[COUNT] = { "a", "b", "c", "d" };
static const char *which(int) { return "int"; }
static const char *which(bool) { return "bool"; }
int main() {
    int rooms = 2;
    Area (*area)[MAX_AREAS] = new Area[rooms + 1][MAX_AREAS];
    area[2][1].n = 10;
    printf("%d %d %d\\n", area[0][0].sum(), area[2][1].sum(), made);
    delete[] area;
    printf("%d %s %s %s\\n", gone, which(Logic::DEFAULT_TALK_SPEED), which(false), Logic::keys[3]);
    return 0;
}
`);

C('templates', `
#include <stdio.h>
template< class type >
class List {
    int num, size;
    type *list;
public:
    List(int granularity = 4);
    ~List();
    int Append(type const &obj);
    type &operator[](int i);
    int Num() const { return num; }
    typedef int cmp_t(const type &, const type &);
    void Sort(cmp_t *cmp);
};
template< class type > inline List<type>::List(int granularity) { num = 0; size = granularity; list = new type[size]; }
template< class type > inline List<type>::~List() { delete[] list; }
template< class type > inline int List<type>::Append(type const &obj) {
    if (num == size) { type *n = new type[size * 2]; for (int i = 0; i < num; i++) n[i] = list[i]; delete[] list; list = n; size *= 2; }
    list[num] = obj;
    return num++;
}
template< class type > inline type &List<type>::operator[](int i) { return list[i]; }
template< class type > inline void List<type>::Sort(cmp_t *cmp) {
    for (int i = 0; i < num; i++) for (int j = i + 1; j < num; j++) if (cmp(list[j], list[i]) < 0) { type t = list[i]; list[i] = list[j]; list[j] = t; }
}
struct P { int a; P() : a(-1) {} P(int x) : a(x) {} };
static int byInt(const int &a, const int &b) { return a - b; }
static int byP(const P &a, const P &b) { return b.a - a.a; }
int main() {
    List<int> li;
    for (int i = 0; i < 10; i++) li.Append((i * 7) % 10);
    li.Sort(byInt);
    for (int i = 0; i < li.Num(); i++) printf("%d ", li[i]);
    List<P> lp(2);
    lp.Append(P(3)); lp.Append(5); lp.Append(P(4));
    lp.Sort(byP);
    printf("| %d %d %d", lp[0].a, lp[1].a, lp[2].a);
    List<const char *> ls;
    ls.Append("x"); ls.Append("y");
    printf(" | %s%s %d\\n", ls[0], ls[1], ls.Num());
    return 0;
}
`);

// Objects at file scope: built before main in the order written, destroyed after it in reverse.
C('globals-and-statics', `
#include <stdio.h>
#include <math.h>
struct Counter {
    static int made;
    int id;
    Counter() : id(++made) { printf("ctor %d\\n", id); }
    ~Counter() { printf("dtor %d\\n", id); }
    static int count() { return made; }
};
int Counter::made = 0;
Counter one;
static Counter many[2];
static float root = sqrtf(16.0f);
static const int N = 3;
static int table[N] = { 1, 2, 3 };
static Counter &lazy() { static Counter c; return c; }
int main() {
    printf("main %d %g %d\\n", Counter::count(), root, table[N - 1]);
    lazy(); lazy();
    printf("after lazy %d\\n", one.count());
    return 0;
}
`);

C('new-delete-arrays', `
#include <stdio.h>
struct T {
    int v;
    T() : v(7) { printf("T() "); }
    T(int x) : v(x) { printf("T(%d) ", x); }
    ~T() { printf("~T(%d) ", v); }
};
int main() {
    T *one = new T(3);
    T *arr = new T[3];
    arr[1].v = 9;
    int *raw = new int[4];
    raw[3] = one->v + arr[0].v + arr[1].v;
    printf("| %d | ", raw[3]);
    delete one;
    delete[] arr;
    delete[] raw;
    T *none = 0;
    delete none;
    printf("\\n");
    return 0;
}
`);

// Conversions the compiler inserts: a constructor from one argument, a conversion function, a
// derived class where its base is wanted, an enum where an int is.
C('implicit-conversions', `
#include <stdio.h>
class Meters {
    double m;
public:
    Meters(double v) : m(v) {}
    operator double() const { return m; }
    Meters operator+(const Meters &o) const { return Meters(m + o.m); }
};
struct Animal { int legs; Animal(int l) : legs(l) {} int count() const { return legs; } };
struct Dog : Animal { Dog() : Animal(4) {} };
static int legs(const Animal &a) { return a.count(); }
static int legsp(const Animal *a) { return a->count(); }
static double twice(double d) { return d * 2; }
enum Colour { RED, GREEN = 5, BLUE };
int main() {
    Meters a = 1.5, b(2);
    Meters c = a + Meters(3);
    Dog d;
    Colour col = BLUE;
    int n = col + 1;
    printf("%g %g %g %d %d %d %d\\n", twice(c), (double)(a + b), (double)c + 0.5, legs(d), legsp(&d), n, GREEN);
    return 0;
}
`);

C('default-args-statics-refs', `
#include <stdio.h>
struct Acc {
    int total;
    Acc() : total(0) {}
    Acc &add(int a, int b = 10, int c = 100) { total += a + b + c; return *this; }
    static int twice(int v = 21) { return v * 2; }
};
static void swap(int &a, int &b) { int t = a; a = b; b = t; }
static int &pick(int &a, int &b, bool first) { return first ? a : b; }
static const int &clamp(const int &v, const int &lo = 0, const int &hi = 9) { return v < lo ? lo : v > hi ? hi : v; }
int main() {
    Acc acc;
    acc.add(1).add(1, 2).add(1, 2, 3);
    int x = 1, y = 2;
    swap(x, y);
    pick(x, y, false) = 50;
    int &r = x;
    r++;
    printf("%d %d %d %d %d %d %d\\n", acc.total, Acc::twice(), Acc::twice(4), x, y, clamp(12), clamp(-3, -1));
    return 0;
}
`);

// Shapes of .kkrieger's player (fr_public, werkkzeug3_kkrieger): arrays of arrays of objects, a local
// one (genmesh.cpp's `sVector sidev[2][64]` in CSGSplitR) and one at file scope (kkriegergame.cpp's
// `sVector SplitHeapVector[2][SPLITHEAPMAX]`) -- each element built in order and destroyed in reverse,
// as one run of elements; and a class first named as a member's type (geneffect.hpp's `class
// GenMaterial *Material;`), which declares it outside that class, where genoverlay.hpp then uses it;
// geneffect.cpp's `::operator delete(EffectData)`, called by name; and engine.cpp's EngMesh::Job, whose
// member `EngMesh::SVCache SVCache[MAXSVCACHE];` hides the enclosing class's type in Job's functions.
C('kkrieger-shapes', `
#include <stdio.h>
class EngMesh {
public:
    struct SVCache { int light; void Init() { light = 3; } };
    struct Job { EngMesh::SVCache SVCache[4]; Job(); int sum(); };
};
EngMesh::Job::Job() { for (int i = 0; i < 4; i++) SVCache[i].Init(); SVCache[2].light = 5; }
int EngMesh::Job::sum() { int s = 0; for (int i = 0; i < 4; i++) s += SVCache[i].light; return s; }
struct GenEffect { class GenMaterial *Material; };
static int pass(GenMaterial *m) { return m == 0; }
class GenMaterial { public: int n; GenMaterial(); int get(); };
GenMaterial::GenMaterial() : n(41) {}
int GenMaterial::get() { return n + 1; }
static int made;
struct V { int id; V() : id(made++) { printf("+%d ", id); } ~V() { printf("-%d ", id); } };
struct P { float x, y; };
V grid[2][3];
static int split() {
    V sides[2][2];
    P pts[3][2];
    pts[2][1].x = 4;
    sides[1][0].id += 100;
    printf("| %d %d %g |", sides[0][1].id, sides[1][0].id, pts[2][1].x);
    return sides[1][1].id;
}
int main() {
    int *raw = (int *)::operator new(4 * sizeof(int));
    raw[3] = 7;
    printf("raw %d\\n", raw[3]);
    EngMesh::Job job;
    printf("job %d\\n", job.sum());
    ::operator delete(raw);
    GenMaterial mat; GenEffect fx; fx.Material = &mat;
    printf("main %d %d %d %d\\n", grid[0][2].id, grid[1][0].id, pass(0), pass(fx.Material));
    // The member's class IS ::GenMaterial: constructed by its constructor, called through the member.
    GenEffect fx2; fx2.Material = new GenMaterial;
    printf("mat %d\\n", fx2.Material->get());
    int r = split();
    printf("\\nsplit %d\\n", r);
    return 0;
}
`);

// Doom 3's idCmdSystem::ArgCompletion_String: a pointer template parameter, its argument an array or &name, and
// the instance named as a callback without being called.
C('template-pointer-param', `
// A pointer non-type template parameter, as Doom 3's idCmdSystem::ArgCompletion_String uses one.
#include <stdio.h>
#include <string.h>

struct Cmd {
	template<const char **strings>
	static void Complete(const char *prefix, void (*callback)(const char *s));
};
template<const char **strings> inline void Cmd::Complete(const char *prefix, void (*callback)(const char *s)) {
	for (int i = 0; strings[i]; i++) if (!strncmp(strings[i], prefix, strlen(prefix))) callback(strings[i]);
}

const char *renderers[] = { "best", "arb", "arb2", "nv10", NULL };
const char *filters[] = { "GL_NEAREST", "GL_LINEAR", NULL };

template<int *counter> struct Counter { static void bump() { ++*counter; } };
int hits;

static void print(const char *s) { printf("  %s\\n", s); }
typedef void (*completion_t)(const char *, void (*)(const char *));

int main() {
	completion_t a = Cmd::Complete<renderers>, b = &Cmd::Complete<filters>;
	printf("arb*:\\n"); a("arb", print);
	printf("GL_L*:\\n"); b("GL_L", print);
	printf("distinct instances: %d\\n", a != b);
	Counter<&hits>::bump(); Counter<&hits>::bump();
	printf("hits %d\\n", hits);
	return 0;
}
`);

// Doom 3's event tables: a derived class's member functions cast to idClass member pointers, called on an idClass *.
C('member-pointer-to-base', `
// Doom 3's event tables (game/gamesys/Class.h): a derived class's member functions cast to pointers to idClass
// members, kept in a table, called later on an idClass * that is the derived object -- one virtual among them.
#include <stdio.h>

class idClass;
typedef void (idClass::*eventCallback_t)(void);
struct idEventDef { const char *name; };
template<class Type> struct idEventFunc { const idEventDef *event; eventCallback_t function; };
#define EVENT(event, function) { &(event), (void (idClass::*)(void))(&function) },

class idClass {
public:
	int id;
	idClass() : id(1) {}
	virtual ~idClass() {}
	virtual void Spawn(void) { printf("idClass::Spawn %d\\n", id); }
	void Dispatch(const idEventFunc<idClass> *table, const char *name) {
		for (int i = 0; table[i].event; i++)
			if (table[i].event->name == name) { (this->*table[i].function)(); return; }
		printf("no %s\\n", name);
	}
};

const idEventDef EV_Activate = { "activate" }, EV_Remove = { "remove" }, EV_Spawn = { "spawn" };

class idEntity : public idClass {
public:
	int health;
	idEntity() : health(100) { id = 2; }
	void Event_Activate(void) { printf("idEntity::Event_Activate health %d id %d\\n", health, id); }
	void Event_Remove(void) { health = 0; printf("idEntity::Event_Remove -> health %d\\n", health); }
	virtual void Spawn(void) { printf("idEntity::Spawn health %d\\n", health); }
	static idEventFunc<idEntity> eventCallbacks[];
};

class idAI : public idEntity {
public:
	int enemies;
	idAI() : enemies(3) { id = 3; }
	virtual void Spawn(void) { printf("idAI::Spawn enemies %d\\n", enemies); }
};

idEventFunc<idEntity> idEntity::eventCallbacks[] = {
	EVENT(EV_Activate, idEntity::Event_Activate)
	EVENT(EV_Remove, idEntity::Event_Remove)
	EVENT(EV_Spawn, idEntity::Spawn)
	{ NULL, NULL }
};

int main() {
	idAI ai;
	idClass *obj = &ai;
	const idEventFunc<idClass> *table = (const idEventFunc<idClass> *)idEntity::eventCallbacks;
	obj->Dispatch(table, EV_Activate.name);
	obj->Dispatch(table, EV_Spawn.name);   // the virtual: idAI's overrider
	obj->Dispatch(table, EV_Remove.name);
	obj->Dispatch(table, EV_Activate.name);
	eventCallback_t spawn = (void (idClass::*)(void))&idAI::Spawn;
	(obj->*spawn)();
	return 0;
}
`);

// Doom 3's exceptions: class objects thrown, caught by reference as themselves or a base, rethrown.
C('exception-class-objects', `
// Doom 3's exceptions: idException thrown as a temporary, a class derived from it caught as itself or as its
// base, by reference (named or not), an int still thrown alongside, and a rethrow to an outer handler.
#include <stdio.h>
#include <string.h>

class idException {
public:
	char error[64];
	idException(const char *text = "") { strcpy(error, text); }
};
class idCompileError : public idException {
public:
	int line;
	idCompileError(const char *text, int l) : idException(text), line(l) {}
};
class idAllocError : public idException {
public:
	idAllocError(const char *text = "") : idException(text) {}
};

static void Fail(int how) {
	if (how == 0) throw idException("fatal");
	if (how == 1) throw idCompileError("syntax", 42);
	if (how == 2) throw idAllocError();
	throw 7;
}
static int Create(int how) {
	try { Fail(how); return 1; }
	catch (idAllocError &) { return -1; }
}

int main() {
	for (int how = 0; how < 4; how++) {
		try {
			try { Fail(how); }
			catch (idCompileError &err) { printf("compile error '%s' line %d\\n", err.error, err.line); err.line++; throw; }
		}
		catch (idException &e) { printf("exception '%s'\\n", e.error); }
		catch (int n) { printf("int %d\\n", n); }
	}
	try { Fail(1); }
	catch (idException &e) { idCompileError &c = (idCompileError &)e; printf("as base: '%s' %d\\n", e.error, c.line); }
	printf("Create: %d\\n", Create(2));
	try { printf("Create: %d\\n", Create(0)); }
	catch (idException &e) { printf("passed through Create: '%s'\\n", e.error); }
	return 0;
}
`);

// Doom 3's idWinStr: conversion functions to a scalar and to a class, one hidden by a derived class's.
C('conversion-hiding-copy-init', `
// Doom 3's idWinStr (ui/Winvar.h): a class with conversions to const char * and to const idStr &, a derived
// class redefining one; used as a subscript's operand, copy-initialising an idStr, passed where a const char * is
// wanted.
#include <stdio.h>
#include <string.h>

class idStr {
public:
	char buf[32];
	char *data;   // points into the object itself, as idStr's does
	idStr() { buf[0] = 0; data = buf; }
	idStr(const idStr &o) { strcpy(buf, o.data); data = buf; }
	idStr(const char *s) { strcpy(buf, s); data = buf; }
	operator const char *() const { return data; }
	int Length() const { return (int)strlen(data); }
};

class idWinStr {
public:
	idStr data;
	idWinStr(const char *s) : data(s) {}
	operator const char *() const { return data.data; }
	operator const idStr &() const { return data; }
};

class idWinBackground : public idWinStr {
public:
	idWinBackground(const char *s) : idWinStr(s) {}
	operator const char *() const { printf("(background's)"); return data.data; }
};

static const char *Find(const char *name) { printf("Find(%s) ", name); return name; }

int main() {
	idWinStr text("^1red");
	if (text[0] == '^') printf("colour code %c\\n", text[1]);
	idStr shadowText = text;
	printf("copy '%s' length %d\\n", (const char *)shadowText, shadowText.Length());
	idWinBackground back("textures/wall");
	printf("%s\\n", Find(back));
	printf("first %c\\n", back[0]);
	return 0;
}
`);

// A lone typedef of void as a parameter list: no parameters (OpenAL's ALvoid).
C('typedef-void-params', `
// OpenAL as Doom 3 reaches it (openal/idal.h): pointers to functions declared with a typedef of void.
#include <stdio.h>
typedef void ALvoid; typedef int ALsizei; typedef unsigned int ALuint; typedef int ALenum;
extern ALvoid ( * idalGenBuffers )( ALsizei, ALuint * );
extern ALenum ( * idalGetError )( ALvoid );
static ALvoid gen(ALsizei n, ALuint *b) { *b = 7 + n; }
static ALenum err(ALvoid) { return 3; }
ALvoid ( * idalGenBuffers )( ALsizei, ALuint * ) = gen;
ALenum ( * idalGetError )( ALvoid ) = err;
#define alGenBuffers idalGenBuffers
int main() { ALuint x; alGenBuffers(1, &x); printf("%u %d\\n", x, idalGetError()); return 0; }
`);

// A template parameter of enumeration type keeps its type in the instance.
C('template-enum-param', `
// Doom 3's idScriptVariable<type, etype_t etype, returnType> and idListDecls_f<declType_t type>: a template parameter
// of enumeration type, passed on where only that enumeration is taken.
#include <stdio.h>
enum etype_t { ev_void, ev_float, ev_string };
struct Obj { const char *GetVariable(const char *name, etype_t t) { static const char *k[] = { "void", "float", "string" }; printf("%s:%s ", name, k[t]); return name; } };
template<class type, etype_t etype> struct Var { void LinkTo(Obj &o, const char *n) { o.GetVariable(n, etype); } };
template<etype_t t> void List(Obj &o) { o.GetVariable("list", t); }
int main() { Obj o; Var<float, ev_float> f; Var<int, ev_string> s; f.LinkTo(o, "speed"); s.LinkTo(o, "name"); List<ev_void>(o); printf("\\n"); return 0; }
`);

// An injected class name with arguments; an overload set picked by its target pointer type.
C('injected-name-overload-target', `
// Doom 3's idListGUILocal and idTypeInfo: inside a class derived from idList<idStr>, idList<int> is idList<int>; and
// an overloaded static member function named as an argument, the parameter's pointer type picking one.
#include <stdio.h>
template<class type> class idList { public: type list[4]; int num; idList() : num(0) {}
  const type &operator[](int i) const { return list[i]; } type &operator[](int i) { return list[i]; } };
struct idStr { const char *s; };
static void SetStateInt(const char *n, const int v) { printf("%s=%d\\n", n, v); }
class Gui : protected idList<idStr> { public: idList<int> m_ids;
  int Sel(int sel) { m_ids.list[1] = 42; list[0].s = "base"; SetStateInt(list[0].s, m_ids[ sel ]); return m_ids[sel]; } };
class C;
struct Info { const char *n; C *(*make)(void); Info(const char *a, C *(*m)(void)) : n(a), make(m) {} };
class C { public: static Info Type; static C *CreateInstance(void); static C *CreateInstance(const char *name); };
Info C::Type("C", C::CreateInstance);
C *C::CreateInstance(void) { printf("CreateInstance()\\n"); return 0; }
C *C::CreateInstance(const char *name) { printf("CreateInstance(%s)\\n", name); return 0; }
int main() { Gui g; printf("%d\\n", g.Sel(1)); C::Type.make(); C::CreateInstance("x"); return 0; }
`);

// A qualification conversion through an array; '\\0' as a null pointer constant.
C('array-qualification-null-char', `
// Doom 3's idSurface_Patch::SampleSinglePatch( const idDrawVert ctrl[3][3], ... ) given an idDrawVert[3][3], and
// Game_local's classname != '\\0', '\\0' being a null pointer constant.
#include <stdio.h>
struct V { int x; };
static int f(const V c[3][3]) { return c[1][2].x; }
static const char *name(int i) { return i ? "light" : 0; }
int main() { V s[3][3]; s[1][2].x = 5; printf("%d\\n", f(s));
  for (int i = 0; i < 2; i++) { const char *classname = name(i); if (classname != '\\0') printf("%s\\n", classname); else printf("none\\n"); }
  return 0; }
`);

// A class enumerator hides a global typedef of its name.
C('enumerator-hides-typedef', `
// Doom 3's idRegister (ui/RegExp.h): a class enumerator FLOAT hiding a global typedef of that name in the class's
// member functions, defined outside it.
#include <stdio.h>
typedef float FLOAT;
class idRegister { public: enum REGTYPE { VEC4 = 0, FLOAT, BOOL, INT }; int type; const char *Name() const; };
const char *idRegister::Name() const { switch (type) { case VEC4: return "vec4"; case FLOAT: return "float"; default: return "other"; } }
int main() { FLOAT f = 1.5f; idRegister r; r.type = idRegister::FLOAT; printf("%s %g\\n", r.Name(), (double)f); return 0; }
`);

// A builtin-typed pointer to function declared in a statement; a parameter hiding a type.
C('builtin-fnptr-param-shadow', `
// Doom 3's win32 layer: a local pointer to function declared with a builtin type (GLimp_ExtensionPointer), and a
// parameter named as a type that it hides in the body (NET_IPSocket's net_interface).
#include <stdio.h>
typedef struct { int ip; } net_interface;
static void hello(void) { printf("hello\\n"); }
static int open_socket(const char *net_interface, int port) { if (net_interface) printf("%s:%d\\n", net_interface, port); return net_interface ? 1 : 0; }
int main() { void (*proc)(void); proc = hello; proc(); net_interface n; n.ip = 3; printf("%d %d %d\\n", open_socket("eth0", 27666), open_socket(0, 1), n.ip); return 0; }
`);

// restrict is a name in C++.
C('restrict-as-a-name', `
// Doom 3's RenderSystem_init.cpp: bool restrict, a name in C++ and C99's keyword in the C PRISM lowers C++ to.
#include <stdio.h>
struct S { int restrict; };
static int f(int restrict) { return restrict * 2; }
int main() { bool restrict = true; S s; s.restrict = 4; printf("%d %d %d\\n", (int)restrict, f(3), s.restrict); return 0; }
`);

// offsetof in C++, as a template's value argument.
C('offsetof-template-arg', `
// Doom 3's idQueueTemplate< pathNode_t, offsetof( pathNode_t, next ) > (game/ai/AI_pathing.cpp): offsetof in C++,
// a nested member too, and as a template's value argument.
#include <stdio.h>
#include <stddef.h>
typedef unsigned char byte;
template< class type, int nextOffset > class idQueueTemplate { public: idQueueTemplate() { first = last = 0; }
  void Add( type *e ) { *((type**)(((byte*)e)+nextOffset)) = 0; if (last) *((type**)(((byte*)last)+nextOffset)) = e; else first = e; last = e; }
  type *Get() { type *e = first; if (e) { first = *((type**)(((byte*)e)+nextOffset)); if (!first) last = 0; } return e; }
  type *first, *last; };
struct pathNode_t { int dir; float delta[2]; pathNode_t *next; struct { int a, b; } inner; };
int main() { pathNode_t a, b, c; a.dir = 1; b.dir = 2; c.dir = 3;
  idQueueTemplate<pathNode_t, offsetof( pathNode_t, next )> q; q.Add(&a); q.Add(&b); q.Add(&c);
  for (pathNode_t *n; (n = q.Get()); ) printf("%d ", n->dir);
  printf("| %d %d\\n", (int)offsetof(pathNode_t, next), (int)offsetof(pathNode_t, inner.b)); return 0; }
`);

// File-scope initialisers C cannot fold: 2-D arrays of objects, an address aligned through an integer.
C('file-scope-dynamic-init', `
// Doom 3's file-scope initialisers: a 2-D array of objects with constructors from nested braces
// (tr_stencilshadow.cpp's pointLightFrustums), and a pointer aligned through an integer (idMatX::tempPtr).
#include <stdio.h>
class idPlane { public: float a, b; idPlane() : a(-1), b(-1) {} idPlane(float x, float y) : a(x), b(y) {} };
idPlane frustums[3][2] = { { idPlane(1, 2), idPlane(3, 4) }, { idPlane(5, 6) } };
struct idMatX { static float temp[20]; static float *tempPtr; };
float idMatX::temp[20];
float *idMatX::tempPtr = (float *)(((int)idMatX::temp + 15) & ~15);
int main() {
  for (int i = 0; i < 3; i++) for (int j = 0; j < 2; j++) printf("%g,%g ", frustums[i][j].a, frustums[i][j].b);
  int off = (int)((char *)idMatX::tempPtr - (char *)idMatX::temp);
  printf("\\naligned %d, within %d\\n", ((int)idMatX::tempPtr & 15) == 0, off >= 0 && off < 16);
  return 0;
}
`);

// The implicit copy assignment beside user operator= overloads that are not one.
C('implicit-copy-assign-beside-overloads', `
// Doom 3's idToken (idlib/Token.h) declares operator=(const idStr &) and operator=(const char *) and no
// copy assignment: one is still declared implicitly, and from an idToken it is the one chosen -- it copies
// the derived members (type, line) and assigns the base through idStr's own operator=.
#include <stdio.h>
#include <string.h>
class Str { public: char s[16]; int assigned;
  Str() : assigned(0) { s[0] = 0; }
  void operator=( const Str &o ) { strcpy( s, o.s ); assigned++; }
  void operator=( const char *t ) { strcpy( s, t ); assigned += 10; } };
class Token : public Str { public: int type, line;
  Token() : type(0), line(0) {}
  void operator=( const Str &o ) { Str::operator=( o ); type = -1; }
  void operator=( const char *t ) { Str::operator=( t ); type = -2; } };
int main() {
  Token a, b; Str plain;
  b = "brace"; b.type = 5; b.line = 7;
  a = b;                   // the implicit Token::operator=(const Token &)
  printf("%s %d %d %d\\n", a.s, a.type, a.line, a.assigned);
  strcpy( plain.s, "str" );
  a = plain;               // operator=(const Str &): type -1
  printf("%s %d %d\\n", a.s, a.type, a.assigned);
  a = "text";              // operator=(const char *): type -2
  printf("%s %d %d\\n", a.s, a.type, a.assigned);
  return 0;
}
`);

// STLport 4.6.2 (corpus/stlport): class template partial specialisation, iterator_traits' shapes
C('partial-specialisation', `#include <stdio.h>
template <class T> struct IsPtr { enum { v = 0 }; };
template <class T> struct IsPtr<T*> { enum { v = 1 }; };
template <class T> struct IsPtr<const T*> { enum { v = 2 }; };
template <class It> struct traits { typedef typename It::value_type value_type; };
template <class T> struct traits<T*> { typedef T value_type; };
template <class A, class B> struct Pair { A a; B b; };
template <class A, class B> struct Same { enum { v = 0 }; };
template <class A> struct Same<A, A> { enum { v = 1 }; };
template <class A, class B> struct First { typedef void type; };
template <class A, class B> struct First<Pair<A, B>, int> { typedef A type; };
template <int N, class T> struct Arr { enum { v = N }; };
template <class T> struct Arr<3, T> { enum { v = 33 }; };
struct V { typedef short value_type; };
int main() {
  traits<double*>::value_type d = 2.5; traits<V>::value_type s = 7;
  First<Pair<char, long>, int>::type c = 'x';
  printf("%d %d %d %g %d %d %d %d %c %d %d\\n", IsPtr<int>::v, IsPtr<int*>::v, IsPtr<const int*>::v, d, (int)sizeof(s),
    Same<int, int>::v, Same<int, char>::v, (int)sizeof(c), c, Arr<3, int>::v, Arr<4, int>::v);
  return 0;
}
`);
// `typename _Alloc::template rebind<_Tp>` (14.2p4)
C('template-keyword-member', `#include <stdio.h>
template <class T> struct A { template <class U> struct rebind { typedef A<U> other; }; T v; };
template <class T, class Al> struct Tr { typedef typename Al::template rebind<T> R; typedef typename R::other type; };
int main() { Tr<char, A<int> >::type x; x.v = 65; printf("%d %d\\n", (int)sizeof(x), x.v); return 0; }
`);
// a statement that starts with `typename` declares (6.8)
C('typename-statement', `#include <stdio.h>
template <class C> struct Traits { typedef int diff; };
template <class C> int count(C n) {
  typename Traits<C>::diff k = 0;
  for (; n > 0; --n) ++k;
  return k;
}
int main() { printf("%d\\n", count(5)); return 0; }
`);
// <cstdio>, <cstring>, <cstdlib> put the C library's names in std as well
C('c-names-in-std', `#include <cstdio>
#include <cstring>
#include <cstdlib>
int main() { char b[8]; std::strcpy(b, "hi"); std::printf("%s %d\\n", b, std::abs(-3)); std::size_t n = std::strlen(b); return (int)n - 2; }
`);
// The C++ runtime's headers: std::exception's hierarchy thrown and caught through a base, the
// allocation functions called by name (nothrow too), placement new, typeid of types and of
// non-polymorphic objects, name() as g++ spells it for the built-in types
C('cxx-runtime-headers', `#include <new>
#include <typeinfo>
#include <exception>
#include <stdio.h>
struct P { int a; P(int x) : a(x) {} };
struct Q { int b; };
template <class T> const char *nameOf(const T &x) { return typeid(x).name(); }
int main() {
  try { throw std::bad_alloc(); }
  catch (std::exception &e) { printf("caught %s\\n", e.what()); }
  char buf[16];
  P *p = new (buf) P(7);
  int *q = new int(3);
  void *r = ::operator new(8);
  ::operator delete(r);
  void *s = ::operator new(4, std::nothrow);
  ::operator delete(s);
  printf("%d %d\\n", p->a, *q);
  delete q;
  const std::type_info &ti = typeid(int), &tq = typeid(Q);
  Q qq;
  printf("%d %d %d %d\\n", ti == typeid(int), ti == tq, typeid(qq) == tq, &typeid(int) == &ti);
  printf("%s %s %s %s\\n", typeid(int).name(), nameOf(3.0), typeid(const char *).name(), typeid(unsigned).name());
  std::set_new_handler(0);
  return 0;
}
`);
// a conversion function template: its argument deduced from the type converted to (14.8.2.3)
C('conversion-template', `#include <stdio.h>
template <class T> struct ref { T *p; ref(T *q) : p(q) {} };
template <class T> class box {
public:
  T *p;
  explicit box(T *q) : p(q) {}
  box(ref<T> r) : p(r.p) {}
  template <class U> operator ref<U>() { return ref<U>(p); }
  template <class U> operator box<U>() { return box<U>(p); }
};
int main() {
  int x = 4;
  box<int> b(&x);
  ref<int> r = b;
  box<int> c = box<int>(b);
  printf("%d %d\\n", *r.p, *c.p);
  return 0;
}
`);
// operator templates found by lookup and deduced; a converting constructor template (reverse_iterator<const T*> from <T*>)
C('operator-and-ctor-templates', `#include <stdio.h>
template <class I> struct traits { typedef int diff; };
template <class I> struct traits<I *> { typedef long diff; };
template <class I> class rit {
protected:
  I cur;
  typedef rit<I> _Self;
public:
  typedef typename traits<I>::diff difference_type;
  rit() {}
  explicit rit(I x) : cur(x) {}
  rit(const _Self &x) : cur(x.cur) {}
  template <class J> rit(const rit<J> &x) : cur(x.base()) {}
  I base() const { return cur; }
};
template <class I> inline bool operator==(const rit<I> &a, const rit<I> &b) { return a.base() == b.base(); }
template <class I> inline bool operator!=(const rit<I> &a, const rit<I> &b) { return !(a == b); }
int main() {
  char s[4] = "abc";
  rit<char *> m(s + 1);
  rit<const char *> c = m;
  rit<const char *> d(s + 1);
  printf("%d %d\\n", c != d, c == d);
  return 0;
}
`);
// an explicit specialisation named (typedef) before it is declared, its members defined out of the class
C('specialisation-named-early', `#include <stdio.h>
namespace N {
template <class C> struct tr {};
template <class C, class T = tr<C> > class sb;
typedef sb<char, tr<char> > csb;
template <class C, class T> class sb { public: C x; };
template <> class sb<char, tr<char> > {
public:
  int g;
  sb(int a);
  ~sb();
  int get() const;
};
sb<char, tr<char> >::sb(int a) : g(a) { if (g == 3) g = 4; if (this->g == 4) g = 5; }
sb<char, tr<char> >::~sb() {}
int sb<char, tr<char> >::get() const { return g + 1; }
}
using namespace N;
int main() { sb<char, tr<char> > s(3); printf("%d\\n", s.get()); return 0; }
`);
// wchar_t is its own type: overloads, specialisations, L literals, typeid name
C('wchar-distinct', `#include <stdio.h>
#include <wchar.h>
#include <typeinfo>
template <class C> struct tr { static int id() { return 1; } };
template <> struct tr<wchar_t> { static int id() { return 2; } };
template <> struct tr<int> { static int id() { return 3; } };
int f(int) { return 10; }
int f(wchar_t) { return 20; }
int g(long) { return 1; }
int g(double) { return 2; }
int main() {
  const wchar_t *s = L"h\\xe9llo";
  wchar_t c = L'x';
  wchar_t d = c + 1;
  printf("%d %d %d %d %d\\n", tr<wchar_t>::id(), tr<int>::id(), f(c), f(3), (int)wcslen(s));
  printf("%d %d %d %s %d\\n", (int)sizeof(wchar_t), (int)d, (int)sizeof(L"abc"), typeid(wchar_t).name(), (int)s[1]);
  printf("%d %d\\n", (int)sizeof(c + c), f(c + c));
  return 0;
}
`);
// a function template named without arguments: the pointer type it converts to deduces them (14.8.2.2) -- cout << endl
C('template-to-pointer', `#include <stdio.h>
struct os;
template <class C> os &nl(os &o);
struct os {
  int n;
  os &operator<<(int v) { printf("%d", v); n++; return *this; }
  os &operator<<(os &(*f)(os &)) { return f(*this); }
};
template <class C> os &nl(os &o) { printf("\\n"); o.n += 10; return o; }
template <class T> T twice(T x) { return x + x; }
int apply(int (*f)(int), int v) { return f(v); }
int main() {
  os o; o.n = 0;
  o << 3 << nl<char>;
  os &(*p)(os &) = nl<char>;
  p(o);
  printf("%d %d\\n", o.n, apply(twice, 21));
  return 0;
}
`);
// and, or, not, bitand, bitor, xor, compl and the assignment forms are tokens (2.5)
C('alternative-tokens', `#include <stdio.h>
int main() {
  int a = 6, b = 3, c = 0;
  if (a > 1 and b < 5 or not c) c = a bitand b;
  c or_eq 8; c xor_eq 1; c and_eq 0xff;
  printf("%d %d %d %d\\n", c, compl a, a bitor b, (a xor b) not_eq 0);
  return 0;
}
`);
// __attribute__((packed)) before a class name and after its body: no padding (DOSBox's DOS structures)
C('packed-attribute', `#include <stdio.h>
#include <stddef.h>
struct A { unsigned char a; unsigned short b; unsigned int c; } __attribute__((packed));
struct B { unsigned char a; unsigned short b; unsigned int c; };
struct __attribute__((packed)) C2 { unsigned char a; unsigned int c; };
int main() { printf("%d %d %d %d %d\\n", (int)sizeof(A), (int)offsetof(A, c), (int)sizeof(B), (int)sizeof(C2), (int)offsetof(C2, c)); return 0; }
`);

/*
 * THE C++11 SUBSET, the part Dear ImGui is written in. Each case is a promise of the language that a
 * wrong lowering prints differently: an overload a nullptr picks, the size an underlying type gives,
 * a range-for that sees each element once and by reference, a lambda's deduced return type.
 */
C11('cxx11-nullptr-overload', `
#include <stdio.h>
static const char *f(int) { return "int"; }
static const char *f(const char *) { return "pointer"; }
struct S { int *p; S() : p(nullptr) {} };
int main() {
  S s; int x = 3; int *q = &x;
  printf("%s %d %d\\n", f(nullptr), s.p == nullptr, q != nullptr);
  return 0;
}
`);
C11('cxx11-enum-base-opaque', `
#include <stdio.h>
typedef unsigned char U8;
enum Dir : int;
enum Small : U8;
struct Spec { Small dir; U8 other; short s; };
static int take(Dir d) { return (int)d * 10; }
enum Dir : int { Dir_None = -1, Dir_Left, Dir_Right, Dir_COUNT };
enum Small : U8 { Small_A, Small_B = 200 };
int main() {
  Spec sp; sp.dir = Small_B; sp.other = 7;
  printf("%d %d %d %d %d\\n", (int)sizeof(Small), (int)sizeof(Spec), take(Dir_Right), (int)sp.dir, Dir_COUNT);
  printf("%d\\n", (int)(Small_B + 100));
  return 0;
}
`);
C11('cxx11-range-for', `
#include <stdio.h>
template<typename T> struct Vec {
  int Size; T Data[8];
  Vec() : Size(0) {}
  void push_back(const T &v) { Data[Size++] = v; }
  T *begin() { return Data; } T *end() { return Data + Size; }
  const T *begin() const { return Data; } const T *end() const { return Data + Size; }
};
struct P { int x, y; };
static int sum(const Vec<int> &v) { int s = 0; for (int e : v) s += e; return s; }
int main() {
  Vec<int> v; for (int i = 1; i <= 5; i++) v.push_back(i * i);
  for (int &e : v) e += 1;
  int arr[4] = { 3, 1, 4, 1 }, n = 0;
  for (int a : arr) { if (a == 1) continue; n += a; }
  Vec<P> ps; P p = { 1, 2 }; ps.push_back(p); p.x = 5; ps.push_back(p);
  for (P &q : ps) q.y *= 10;
  for (const P &q : ps) printf("(%d,%d)", q.x, q.y);
  printf(" %d %d\\n", sum(v), n);
  return 0;
}
`);
C11('cxx11-lambda-captureless', `
#include <stdio.h>
#include <stdlib.h>
typedef const char *(*Getter)(void *data, int idx);
static const char *pick(Getter g, void *d, int i) { return g(d, i); }
static int apply(int (*f)(int, int), int a, int b) { return f(a, b); }
int main() {
  const char *names[] = { "zero", "one", "two" };
  int v[6] = { 5, 3, 9, 1, 7, 2 };
  qsort(v, 6, sizeof(int), [](const void *a, const void *b) -> int { return *(const int *)a - *(const int *)b; });
  for (int i = 0; i < 6; i++) printf("%d ", v[i]);
  printf("%s %d", pick([](void *d, int i) { return ((const char **)d)[i]; }, names, 2), apply([](int a, int b) { return a * b + 1; }, 6, 7));
  void (*hello)() = []() { printf(" hi"); };
  hello();
  printf("\\n");
  return 0;
}
`);
/*
 * A lambda that captures by name is an object: a reference member for `&x` (the closure sees and
 * makes later changes), a copy for `x` (taken when the lambda is evaluated), a const call operator
 * unless `mutable`. Passed to function templates that call it, as the Benchmarks Game's
 * fannkuchredux.gpp-3 (std::generate with [&i]) and fasta.gpp (std::count_if with [p], inside a
 * member function) do; a class captured by copy is copied and destroyed with the closure.
 */
C11('cxx11-lambda-captures', `
#include <stdio.h>
struct Noisy {
  int v;
  Noisy(int x) : v(x) { printf("[make %d]", v); }
  Noisy(const Noisy &o) : v(o.v + 100) { printf("[copy %d]", v); }
  ~Noisy() { printf("[drop %d]", v); }
};
template <class F> static void fill(int *a, int n, F f) { for (int k = 0; k < n; k++) a[k] = f(); }
template <class F> static int count(const float *a, int n, F f) { int c = 0; for (int k = 0; k < n; k++) if (f(a[k])) c++; return c; }
template <class F> static int twice(F f) { f(); return f(); }
// The variables change after the closure is made and before it is called.
template <class F> static int later(F f, int *b, int *s) { *b = 1000; *s = 4; return f(2); }
struct Table {
  float t[5];
  int i;
  int below(float p) const { return count(t, 5, [p](float i) { return p >= i; }); }
};
int main() {
  int i = 0, a[5];
  fill(a, 5, [&i]() { return ++i; });
  for (int k = 0; k < 5; k++) printf("%d ", a[k]);
  printf("i=%d\\n", i);
  int base = 10, step = 3;
  printf("%d\\n", later([base, &step](int x) { return base + step * x; }, &base, &step));
  int n = 0;
  printf("%d ", twice([n]() mutable { return ++n; }));
  printf("n=%d\\n", n);
  Table tb = { { 0.1f, 0.2f, 0.5f, 0.7f, 0.9f }, 7 };
  printf("%d %d\\n", tb.below(0.5f), tb.below(0.05f));
  {
    Noisy z(1);
    printf(" %d", twice([z]() { return z.v; }));
    printf(" %d", twice([&z]() { return z.v; }));
  }
  printf("\\n");
  return 0;
}
`);
C11('cxx11-constexpr-static-assert', `
#include <stdio.h>
#include <stddef.h>
struct V2 { float x, y; constexpr V2() : x(0.0f), y(0.0f) {} constexpr V2(float a, float b) : x(a), y(b) {} };
struct Cmd { V2 a; int n; };
static_assert(sizeof(V2) == 8, "V2 is two floats");
static_assert(offsetof(Cmd, n) == sizeof(V2), "");
int main() {
  static_assert(sizeof(int) == 4, "int");
  V2 v(1.5f, 2.5f), z;
  printf("%g %g %g\\n", v.x, v.y, z.x);
  return 0;
}
`);

/*
 * What Dear ImGui found in the C++98 rules themselves, each a case g++ prints one way and a wrong
 * lowering another.
 */
// argument-dependent lookup JOINS ordinary lookup: inside N, log(g, ...) also reaches ::log(Ctx &, ...)
C('adl-joins-ordinary-lookup', `
#include <stdio.h>
struct Ctx { int n; };
static const char *logv(Ctx &, const char *) { return "global(Ctx&)"; }
namespace N {
  const char *logv(const char *) { return "N(const char*)"; }
  const char *run(Ctx &g) { return logv(g, "x"); }
  const char *run2() { return logv("y"); }
}
int main() { Ctx c = { 1 }; printf("%s %s\\n", N::run(c), N::run2()); return 0; }
`);
// by value against by reference to const: a tie, which the plain function wins over a template's instance;
// T & against const T & still picks T & for a non-const lvalue (13.3.3.2/3)
C('overload-ref-const-tie', `
#include <stdio.h>
struct V { float x; };
template<typename T> static const char *pick(T, T) { return "template"; }
static const char *pick(const V &, const V &) { return "plain"; }
static const char *g(V &) { return "ref"; }
static const char *g(const V &) { return "cref"; }
int main() { V a = { 1 }, b = { 2 }; const V c = { 3 }; printf("%s %s %s %s\\n", pick(a, b), pick(1, 2), g(a), g(c)); return 0; }
`);
// with no class operand, a user operator== is a candidate only if a parameter is the enumeration's type
C('enum-operator-candidates', `
#include <stdio.h>
struct Ref { int v; Ref(int x) : v(x) {} };
static bool operator==(const Ref &, const Ref &) { return false; }
enum Key { Key_A = 3, Key_COUNT = 7 };
enum Mode { Mode_X, Mode_Y };
static bool operator==(Mode, int) { return true; }
static const int names[7] = { 0 };
int main() {
  printf("%d %d %d\\n", Key_COUNT == (int)(sizeof(names) / sizeof(*names)), Key_A == 4, Mode_Y == 99);
  return 0;
}
`);
// a class defined in a function reaches the function's static object; a static initialised from a local is
// initialised the first time control passes, once
C('local-class-reads-function-static', `
#include <stdio.h>
static int run(int seed) {
  static int base = 40;
  static int first = seed * 2;
  struct Node { static int get(int k) { return base + k; } };
  base++;
  return Node::get(1) * 1000 + first;
}
int main() { int a = run(3); int b = run(5); printf("%d %d\\n", a, b); return 0; }
`);
// a placement operator new with an argument of its own, called with the object's size first
C('placement-new-own-operator', `
#include <stdio.h>
#include <stdlib.h>
struct Wrap {};
inline void *operator new(size_t n, Wrap, void *p) { printf("new %d ", (int)n); return p; }
inline void operator delete(void *, Wrap, void *) {}
struct P { int a, b; P(int x) : a(x), b(x * 2) {} };
int main() { void *m = malloc(sizeof(P)); P *p = new(Wrap(), m) P(21); printf("%d %d\\n", p->a, p->b); free(m); return 0; }
`);
// ...and its operator new[], given the whole size, for an array that delete[] takes back: the count is evaluated
// once, and the objects are built and destroyed
C('new-array-own-operator', `
#include <stdio.h>
#include <stdlib.h>
static int asked, line;
void *operator new[](size_t n, const char *f, int l) { asked = (int)n; line = l + f[0]; return malloc(n); }
void operator delete[](void *p, const char *, int) { free(p); }
static int alive;
struct P { int a; P() : a(++alive) {} ~P() { alive--; } };
struct Q { int a, b; };
int main() {
    int k = 3;
    short *s = new("A", 5) short[k++];
    printf("%d %d %d\\n", asked, line, k);
    Q *q = new("A", 6) Q[4]; q[3].b = 9;
    printf("%d %d\\n", asked, q[3].b);
    P *p = new("B", 7) P[k];
    printf("%d %d %d %d\\n", line, p[0].a, p[3].a, alive);
    delete[] p; delete[] q; delete[] s;
    printf("%d\\n", alive);
    return 0;
}
`);
// a function template of a namespace defined from outside it, whose parameter is const only there
C('namespace-template-out-of-line', `
#include <stdio.h>
namespace N { template<typename T> T clampv(T v, T lo, T hi); }
template<typename T> T N::clampv(const T v, const T lo, const T hi) { return v < lo ? lo : v > hi ? hi : v; }
int main() { printf("%d %g\\n", N::clampv(15, 0, 10), N::clampv(-0.5, 0.0, 1.0)); return 0; }
`);
// sizeof(T(x)) is the size of an expression when T(x) cannot be a type
C('sizeof-functional-cast', `
#include <stdio.h>
struct L { int a[5]; L(void *) {} };
int main() { printf("%d %d\\n", (int)sizeof(L(0)), (int)sizeof(L)); return 0; }
`);
// C++11: braces as an argument (a constructor's, an aggregate's), `T x = {}` of a class with a
// constructor, an array of such classes from braces, sizeof of a member named by its class
C11('cxx11-list-init', `
#include <stdio.h>
#include <string.h>
struct V2 { float x, y; V2() : x(-1), y(-1) {} V2(float a, float b) : x(a), y(b) {} };
struct Pair { int id; int win; };
struct Rect { unsigned short x, y; Rect() { memset((void *)this, 0, sizeof(*this)); x = 9; } };
struct IO { int down[5]; float wheel; };
static float area(const V2 &a, const V2 &b) { return (b.x - a.x) * (b.y - a.y); }
static int idOf(const Pair &p) { return p.id * 10 + p.win; }
int main() {
  const V2 pts[3] = { { 0.0f, 1.0f }, { 2.0f, 3.0f }, { 4.0f, 5.0f } };
  Rect r = {};
  V2 d = {};
  const char *args[] { "open", "--", 0 };
  printf("%g %d %g %g %d %d %s %d\\n", area({ 1, 1 }, { 4, 3 }), idOf({ 7, 2 }), pts[2].y, d.x, r.x, r.y, args[1], (int)(sizeof(IO::down) / sizeof(*IO::down)));
  return 0;
}
`);

// integral constants fold as the compiler folds them: each operand of its type, 64 bits where it is long long,
// a cast's width, unsigned arithmetic -- in array sizes, case labels and const objects alike
C('constant-folding-typed', `
#include <stdio.h>
static const long long S64_MIN = -9223372036854775807LL - 1;
static const unsigned long long U64_MAX = (2ULL * 9223372036854775807LL + 1);
static const unsigned char NARROW = 300;
static const unsigned UHALF = (unsigned)-1 / 2;
static const int SHIFTED = (int)(1u << 31) >> 4;
static int sized[(unsigned char)300];
enum { NEG_DIV = -7 / 2, NEG_MOD = -7 % 2, WIDE = (unsigned short)70000 };
static const char *which(unsigned short v) { switch (v) { case (unsigned short)70000: return "wrapped"; case 4464 + 1: return "other"; } return "none"; }
int main() {
  printf("%lld %llu %d %u %d\\n", S64_MIN / 2, U64_MAX / 2, (int)NARROW, UHALF, SHIFTED);
  printf("%d %d %d %d %s\\n", (int)(sizeof(sized) / sizeof(*sized)), NEG_DIV, NEG_MOD, WIDE, which(4464));
  const long long local = S64_MIN / 2 + 1;
  printf("%d %d\\n", local < 0, (int)(U64_MAX / 2 > (unsigned long long)S64_MIN));
  return 0;
}
`);

// C++11 default member initialisers: the implicit default constructor and a constructor that does not name the
// member both apply them; one that names it does not; a class member from braces is list-initialised. Dear
// ImGui's TableMergeDrawChannels keeps a local struct MergeGroup { ...; int ChannelsCount = 0; } merge_groups[4].
C11('cxx11-default-member-initialisers', `
#include <stdio.h>
struct V { float x, y; V() : x(-1), y(-1) {} V(float a, float b) : x(a), y(b) {} };
struct Group { V clip; int count = 7; const char *mask = 0; char name[8] = "grp"; int pair[3] = { 4, 5 }; V at{ 2.5f, 3.5f }; };
struct Named { int a = 1, b = 2; Named() : b(20) {} Named(int v) : a(v) {} };
int main() {
  int junk[64]; for (int i = 0; i < 64; i++) junk[i] = 0x5a5a5a5a; (void)junk;
  Group g[2];
  Named n1, n2(30);
  printf("%d %d %s %d %d %d %g %g %g\\n", g[1].count, g[1].mask == 0, g[1].name, g[1].pair[0], g[1].pair[1], g[1].pair[2], g[1].clip.x, g[1].at.x, g[1].at.y);
  printf("%d %d %d %d\\n", n1.a, n1.b, n2.a, n2.b);
  return 0;
}
`);

// decltype (7.1.6.2/4), which libstdc++'s <bits/c++config.h> opens with (`typedef decltype(nullptr) nullptr_t`): a
// name is its declared type, `(g)` and any other lvalue a reference to it, a prvalue its type. Which one is seen by a
// partial specialisation on T& and by assigning through the declared variable.
C11('cxx11-decltype', `
#include <stdio.h>
typedef decltype(nullptr) np_t;
struct S { int m; double d; };
int g = 5;
int &gr = g;
int f(int x) { return x * 2; }
template <class T> struct Is { static const int v = 0; };
template <class T> struct Is<T &> { static const int v = 1; };
int main() {
  decltype(g) a = 3;
  decltype((g)) b = g;
  decltype(gr) c = g;
  decltype(f(1)) d = 7;
  S s = { 1, 2.5 };
  decltype(s.d) e = s.d;
  decltype(s.m + 1) h = 9;
  np_t p = nullptr;
  b = 11; c += 1; a += 1;
  printf("%d %d %d %d %g %d %d %d\\n", a, g, d, (int)sizeof(e), e, h, p == 0, (int)sizeof(decltype(s)));
  printf("%d %d %d %d %d\\n", Is<decltype(g)>::v, Is<decltype((g))>::v, Is<decltype(gr)>::v, Is<decltype(a + 1)>::v, Is<decltype(s.m)>::v);
  return 0;
}
`);

// Parameter packs of class templates (14.5.3), as <type_traits> writes them: __or_ over any number of traits by
// partial specialisations, the last ending in a pack; sizeof...; a pack expanded inside another template's arguments
// (list<Ts*...>) and matched out of one (len<list<Ts...> >); a pack of values peeled one at a time.
C11('cxx11-class-packs', `
#include <stdio.h>
struct false_type { static const bool value = false; };
struct true_type { static const bool value = true; };
template<bool C, typename A, typename B> struct conditional { typedef A type; };
template<typename A, typename B> struct conditional<false, A, B> { typedef B type; };
template<typename...> struct or_;
template<> struct or_<> : false_type { };
template<typename B1> struct or_<B1> : B1 { };
template<typename B1, typename B2> struct or_<B1, B2> : conditional<B1::value, B1, B2>::type { };
template<typename B1, typename B2, typename B3, typename... Bn>
struct or_<B1, B2, B3, Bn...> : conditional<B1::value, B1, or_<B2, B3, Bn...> >::type { };
template<typename... Ts> struct count { static const unsigned n = sizeof...(Ts); };
template<typename T, typename... Rest> struct first { typedef T type; static const unsigned rest = sizeof...(Rest); };
template<typename... Ts> struct list { };
template<typename L> struct len;
template<typename... Ts> struct len<list<Ts...> > { static const unsigned n = sizeof...(Ts); };
template<typename T> struct ptrs;
template<typename... Ts> struct ptrs<list<Ts...> > { typedef list<Ts*...> type; };
template<int... N> struct sum;
template<> struct sum<> { static const int v = 0; };
template<int H, int... N> struct sum<H, N...> { static const int v = H + sum<N...>::v; };
template<typename... Ts> struct pick { static const int v = 0; };
template<typename T> struct pick<T> { static const int v = 1; };
template<typename T, typename... R> struct pick<T, R...> { static const int v = 2; };
int main() {
  printf("%d %d %d %d %d\\n", or_<>::value, or_<true_type>::value, or_<false_type, false_type>::value,
    or_<false_type, false_type, false_type, true_type>::value, or_<false_type, false_type, false_type, false_type, false_type>::value);
  printf("%u %u %u %d\\n", count<>::n, count<int, char, double>::n, first<int, char, char>::rest, (int)sizeof(first<double, int>::type));
  printf("%u %u %d\\n", len<list<> >::n, len<ptrs<list<int, char> >::type>::n, sum<1, 2, 3, 4>::v);
  printf("%d %d %d\\n", pick<>::v, pick<int>::v, pick<int, char>::v);
  return 0;
}
`);
// Function parameter packs (14.5.3, 14.8.2.1): `Args&&... args` deduced from the trailing arguments, forwarding
// references (an lvalue makes T a reference, collapsed), std::forward/move as <utility> writes them, a pack expanded
// in a call, a trailing return type naming the parameters, sizeof... of an unnamed pack, xvalues binding to T&&.
C11('cxx11-function-packs', `
#include <stdio.h>
template<typename T> struct remove_reference { typedef T type; };
template<typename T> struct remove_reference<T&> { typedef T type; };
template<typename T> struct remove_reference<T&&> { typedef T type; };
template<typename T> T&& forward(typename remove_reference<T>::type& t) noexcept { return static_cast<T&&>(t); }
template<typename T> typename remove_reference<T>::type&& move(T&& t) noexcept { return static_cast<typename remove_reference<T>::type&&>(t); }

struct A { int v; void construct(int *p, const int &x) { *p = x + v; } };
struct traits {
  template<typename T, typename... Args>
  static void S_construct(A &a, T *p, Args&&... args) { a.construct(p, forward<Args>(args)...); }
  template<typename T, typename... Args>
  static auto construct(A &a, T *p, Args&&... args) -> decltype(S_construct(a, p, forward<Args>(args)...))
  { S_construct(a, p, forward<Args>(args)...); }
};
static int count() { return 0; }
template<typename... Ts> static int count(int, Ts... ts) { return 1 + count(ts...); }
template<typename... Ts> static unsigned n(Ts&&...) { return sizeof...(Ts); }
static int take(int &&r) { return r * 2; }
static int pick(const int &) { return 1; }
static int pick(int &&) { return 2; }

int main() {
  A a = { 10 };
  int slot = 0;
  const int x = 5;
  traits::construct(a, &slot, x);
  int y = 7;
  printf("%d %d %d %u %u\\n", slot, count(1, 2, 3), count(), n(y, x, 3.5), n());
  printf("%d %d %d %d\\n", take(move(y)), pick(y), pick(3), pick(move(y)));
  return 0;
}
`);
// libstdc++'s alloc_traits: two function templates that differ only in their return type (_Require<...>), chosen
// by SFINAE; an alias template over a pack; a default template argument that fails to substitute (a deduction
// failure, not an error); a member template whose default names the enclosing instance's parameters.
C11('cxx11-sfinae-overloads', `
#include <stdio.h>
template<typename T, T v> struct integral_constant { static constexpr T value = v; typedef integral_constant type; };
typedef integral_constant<bool, true> true_type;
typedef integral_constant<bool, false> false_type;
template<bool, typename T = void> struct enable_if { };
template<typename T> struct enable_if<true, T> { typedef T type; };
template<typename...> struct and_;
template<> struct and_<> : public true_type { };
template<typename B1> struct and_<B1> : public B1 { };
template<typename B1, typename B2> struct and_<B1, B2> : public integral_constant<bool, B1::value && B2::value> { };
template<typename P> struct not_ : public integral_constant<bool, !P::value> { };
template<typename... C> using Require = typename enable_if<and_<C...>::value>::type;
template<typename T> T&& declval() noexcept;

struct Alloc { void construct(int *p, int v) { *p = v; } };
struct Traits {
  template<typename T, typename... Args> struct helper {
    template<typename A2, typename = decltype(declval<A2*>()->construct(declval<T*>(), declval<Args>()...))>
    static true_type test(int);
    template<typename> static false_type test(...);
    using type = decltype(test<Alloc>(0));
  };
  template<typename T, typename... Args> using has_construct = typename helper<T, Args...>::type;
  template<typename T, typename... Args>
  static Require<has_construct<T, Args...>> S_construct(Alloc &a, T *p, Args&&... args) { a.construct(p, args...); }
  template<typename T, typename... Args>
  static Require<not_<has_construct<T, Args...>>> S_construct(Alloc &, T *p, Args&&... args) { *p = -1; }
};

int main() {
  Alloc a; int x = 0; long y = 0;
  Traits::S_construct(a, &x, 4);
  printf("%d %d %d\\n", x, (int)Traits::has_construct<int, int>::value, (int)Traits::has_construct<long, int>::value);
  Traits::S_construct(a, (int *)&y, 4);
  return 0;
}
`);
// _GLIBCXX_HAS_NESTED_TYPE: `__test<T>(0)` against `_Wrap_type<typename T::cat>*` -- a parameter with nothing
// left to deduce takes no part in deduction, so the 0 converts to the pointer.
C11('cxx11-nested-type-detector', `
#include <stdio.h>
struct true_type { static const bool value = true; };
struct false_type { static const bool value = false; };
template<typename T> class has_cat_helper {
  template<typename U> struct Wrap { };
  template<typename U> static true_type test(Wrap<typename U::cat>*);
  template<typename U> static false_type test(...);
public:
  typedef decltype(test<T>(0)) type;
};
template<typename T> struct has_cat : public has_cat_helper<T>::type { };
struct A { typedef int cat; };
struct B { };
template<typename I> struct wrap { typedef typename I::cat cat; };
int main() {
  printf("%d %d %d %d\\n", (int)has_cat<A>::value, (int)has_cat<B>::value, (int)has_cat<int *>::value, (int)has_cat<wrap<A> >::value);
  return 0;
}
`);
// __alloctr_rebind: a template template parameter (`template<typename, typename...> class A`) matched out of an
// instance in a partial specialisation and instantiated again with other arguments; `A::template rebind<U>::other`.
C11('cxx11-template-templates', `
#include <stdio.h>
struct true_type { static const bool value = true; };
struct false_type { static const bool value = false; };
template<typename T> struct alloc { template<typename U> struct rebind { typedef alloc<U> other; }; };
template<typename T, typename... R> struct bare { };

template<typename A, typename T> struct helper {
  template<typename A2, typename T2> static true_type chk(typename A2::template rebind<T2>::other*);
  template<typename, typename> static false_type chk(...);
  using type = decltype(chk<A, T>(nullptr));
};
template<typename A, typename T, bool = helper<A, T>::type::value> struct rb;
template<typename A, typename T> struct rb<A, T, true> { typedef typename A::template rebind<T>::other type; static const int k = 1; };
template<template<typename, typename...> class A, typename T, typename U, typename... R>
struct rb<A<U, R...>, T, false> { typedef A<T, R...> type; static const int k = 2; };

int main() {
  printf("%d %d\\n", (int)helper<alloc<int>, char>::type::value, (int)helper<bare<int>, char>::type::value);
  printf("%d %d\\n", rb<alloc<int>, char>::k, rb<bare<int, long>, char>::k);
  return 0;
}
`);
// A value parameter's default that is a template-id ending in `>>` (`or2<isint<T>, isptr<T>>::value`): the `>>`
// closes the inner list and the outer one, so `::value` qualifies or2<...>, not isptr<T>.
C11('cxx11-value-defaults', `
#include <stdio.h>
template<typename T, T v> struct ic { static constexpr T value = v; };
template<typename A, typename B> struct or2 : ic<bool, A::value || B::value> { };
template<typename T> struct isint : ic<bool, false> { };
template<> struct isint<int> : ic<bool, true> { };
template<typename T> struct isptr : ic<bool, false> { };
template<typename T> struct isptr<T*> : ic<bool, true> { };
template<typename T, bool = or2<isint<T>, isptr<T>>::value, bool = true> struct safe;
template<typename T> struct safe<T, true, true> { static const int k = 1; };
template<typename T> struct safe<T, false, true> { static const int k = 2; };
template<typename T, bool B> struct safe<T, B, false> { static const int k = 3; };
int main() {
  printf("%d %d %d %d\\n", safe<int>::k, safe<char *>::k, safe<double>::k, safe<short>::k);
  return 0;
}
`);
// `template<class T, class A> template<class... Args> void vec<T, A>::emplace_back(Args&&...)`: a member template
// of a class template defined outside both, as vector.tcc defines emplace_back.
C11('cxx11-outofline-member-templates', `
#include <stdio.h>
template<typename T> T&& fwd(T& t) { return static_cast<T&&>(t); }
template<typename T, typename A>
struct vec {
  T items[4]; int n;
  template<typename... Args> void emplace_back(Args&&... args);
  void push_back(T &&x) { emplace_back(static_cast<T&&>(x)); }
  template<typename U> int twice(U u);
};
template<typename T, typename A>
  template<typename... Args>
    void vec<T, A>::emplace_back(Args&&... args) { items[n++] = T(args...); }
template<typename T, typename A>
  template<typename U>
    int vec<T, A>::twice(U u) { return (int)(u * 2) + n; }
int main() {
  vec<int, char> v; v.n = 0;
  v.push_back(4); v.emplace_back(5);
  printf("%d %d %d %d\\n", v.n, v.items[0], v.items[1], v.twice(10));
  return 0;
}
`);
// Two member templates that share a name, allocator<T>::rebind and traits<A>::rebind: an instance of each is its
// own class (instances were once keyed by the template's name, so rebind<int> was whichever came first).
C11('cxx11-same-named-member-templates', `
#include <stdio.h>
template<typename T> struct alloc { template<typename U> struct rebind { typedef alloc<U> other; static const int k = 1; }; };
template<typename A> struct traits { template<typename U> struct rebind { typedef typename A::template rebind<U>::other other; static const int k = 2; }; };
int main() {
  printf("%d %d %d\\n", traits<alloc<char> >::rebind<int>::k, alloc<char>::rebind<int>::k, (int)sizeof(traits<alloc<char> >::rebind<int>::other));
  return 0;
}
`);
// The rest of what <type_traits> and <bits/stl_vector.h> lean on: g++'s __is_*/__has_* intrinsics and
// __underlying_type, the noexcept operator, = default / = delete, alias declarations and alias templates,
// `using Base::g` beside an overload (the base's g then competes as a member of Sub, 13.3.1/4), char16_t/char32_t,
// alignof.
C11('cxx11-traits-and-declarations', `
#include <stdio.h>
struct Empty { };
struct Poly { virtual ~Poly() { } };
struct Abs { virtual void f() = 0; };
struct Pod { int a; char b; };
struct Dtor { ~Dtor() { } };
struct Der : Pod { };
enum E { e0, e1 = 7 };
enum F { f0 = -1 };
struct D { D() = default; D(int v) : x(v) { } int x; };
struct NoCopy { NoCopy() { } NoCopy(const NoCopy &) = delete; };
struct Base { int g(int v) { return v + 1; } };
struct Sub : Base { using Base::g; int g(double) { return 100; } };
using Int = int;
template<typename T> using Ptr = T *;
void may() { }
void never() noexcept { }
template<typename T> struct holder { typedef __underlying_type(T) U; static int neg() { U v = 0; v = v - 1; return v < 0; } };
int main() {
  printf("%d %d %d %d %d\\n", __is_empty(Empty), __is_empty(Pod), __is_polymorphic(Poly), __is_abstract(Abs), __is_abstract(Poly));
  printf("%d %d %d %d %d\\n", __is_pod(Pod), __is_pod(Dtor), __has_trivial_destructor(Dtor), __is_base_of(Pod, Der), __is_base_of(Der, Pod));
  printf("%d %d %d %d\\n", __is_enum(E), __is_enum(int), __is_class(Pod), __has_virtual_destructor(Poly));
  printf("%d %d %d\\n", (int)noexcept(may()), (int)noexcept(never()), (int)noexcept(1 + 2));
  D d; D d2(5);
  (void)d;
  Int i = 3; Ptr<int> p = &i;
  Sub s;
  char16_t c16 = 0xffff; char32_t c32 = 0x10ffff;
  printf("%d %d %d %d %u %u\\n", d2.x, *p, s.g(4), s.g(1.5), (unsigned)c16, (unsigned)c32);
  printf("%u %u %u %d %d\\n", (unsigned)sizeof(char16_t), (unsigned)alignof(short), (unsigned)__alignof__(Pod), holder<F>::neg(), holder<E>::neg());
  return 0;
}
`);
// basic_string's _Rep: static data members of a class nested in a class template, defined outside both
// (`template<...> const T str<C, A>::Rep::max_size = ...`), their initialisers naming the nested class's base
// with sizeof -- a name the parser, at file scope, could not know for a type.
C11('cxx11-nested-static-members', `
#include <stdio.h>
template<typename C, typename A>
struct str {
  typedef unsigned size_type;
  static const size_type npos = static_cast<size_type>(-1);
  struct Rep_base { size_type len, cap; int refc; };
  struct Rep : Rep_base {
    static const size_type max_size;
    static const C terminal;
    static size_type empty_storage[(sizeof(Rep_base) + sizeof(C) + sizeof(size_type) - 1) / sizeof(size_type)];
  };
  size_type limit() const { return Rep::max_size; }
  C term() const { return Rep::terminal; }
};
template<typename C, typename A>
  const typename str<C, A>::size_type
  str<C, A>::Rep::max_size = (((npos - sizeof(Rep_base)) / sizeof(C)) - 1) / 4;
template<typename C, typename A>
  const C str<C, A>::Rep::terminal = C();
template<typename C, typename A>
  typename str<C, A>::size_type str<C, A>::Rep::empty_storage[(sizeof(Rep_base) + sizeof(C) + sizeof(size_type) - 1) / sizeof(size_type)];
int main() {
  str<char, int> s; str<short, int> w;
  printf("%u %u %d %u\\n", s.limit(), w.limit(), (int)s.term(), (unsigned)sizeof(str<char, int>::Rep::empty_storage));
  return 0;
}
`);
// Member functions of classes nested in a class template, one and two levels down, defined outside them all
// (`str<C, A>::Rep::Deep::get`), each instance's nested class finding its own.
C11('cxx11-nested-member-functions', `
#include <stdio.h>
template<typename C, typename A>
struct str {
  struct Rep { int refc; int bump(int by); static int twice(C c); struct Deep { int get() const; }; };
  struct Other { int bump(int by); };
  Rep r;
  int go() { r.refc = 1; typename Rep::Deep d; Other o; return r.bump(4) + Rep::twice(C(3)) + d.get() + o.bump(1000); }
};
template<typename C, typename A>
  int str<C, A>::Rep::bump(int by) { refc += by * (int)sizeof(C); return refc; }
template<typename C, typename A>
  int str<C, A>::Other::bump(int by) { return by * 2; }
template<typename C, typename A>
  int str<C, A>::Rep::twice(C c) { return 2 * c; }
template<typename C, typename A>
  int str<C, A>::Rep::Deep::get() const { return 100 * (int)sizeof(A); }
int main() {
  str<char, int> a; str<short, char> b;
  printf("%d %d\\n", a.go(), b.go());
  return 0;
}
`);
// basic_string's two _S_construct: member templates alike in their counts, told apart by their parameter
// types when defined out of line -- with a template parameter named otherwise than in the declaration.
C11('cxx11-overloaded-member-templates', `
#include <stdio.h>
struct in_tag { }; struct fwd_tag { };
template<typename C>
struct str {
  template<class I> static int make(I b, I e, in_tag);
  template<class F> static int make(F b, F e, fwd_tag);
  static int make(int n, C c);
};
template<typename C>
  template<typename I>
    int str<C>::make(I b, I e, in_tag) { return 1 + (int)(e - b); }
template<typename C>
  template<typename I>
    int str<C>::make(I b, I e, fwd_tag) { return 100 + (int)(e - b); }
template<typename C>
  int str<C>::make(int n, C c) { return n * c; }
int main() {
  const char *s = "abcd";
  printf("%d %d %d\\n", str<char>::make(s, s + 3, in_tag()), str<char>::make(s, s + 2, fwd_tag()), str<char>::make(3, (char)2));
  return 0;
}
`);
// A value parameter's default is any constant expression but for a bare `>`: `A::value == B::value`,
// `!__is_final(T) && __is_empty(T)`, `W < sizeof(int) * 8` (sizeof of a scalar folded, as the ABI fixes it);
// `struct F final`; GNU attributes after a parameter's name.
C11('cxx11-template-value-defaults', `
#include <stdio.h>
struct yes { static const bool value = true; };
struct no { static const bool value = false; };
template<typename A, typename B, bool = A::value == B::value> struct same_answer { static const int v = 0; };
template<typename A, typename B> struct same_answer<A, B, true> { static const int v = 1; };
template<typename T, bool use = !__is_final(T) && __is_empty(T)> struct ebo { static const int v = 10; };
template<typename T> struct ebo<T, true> { static const int v = 11; };
template<unsigned W, bool = W < sizeof(int) * 8> struct narrow { static const int v = 20; };
template<unsigned W> struct narrow<W, false> { static const int v = 21; };
struct E { };
struct F final { };
static int unused_arg(int a __attribute__((__unused__)), const int &b __attribute__ ((__unused__))) { return 5; }
int main() {
  printf("%d %d %d %d %d %d %d %d\\n", same_answer<yes, yes>::v, same_answer<yes, no>::v, ebo<E>::v, ebo<F>::v, ebo<int>::v,
         narrow<8>::v, narrow<32>::v, unused_arg(1, 2));
  return 0;
}
`);

// sizeof and __alignof__ of classes folded where a constant is needed -- libstdc++'s __aligned_buffer names
// aligned_storage<sizeof(_Tp), alignment_of<_Tp>::value>: i386's layout of the members needStruct writes (the table
// pointer, the bases, the fields); __alignof__ of a double or a long long is g++'s preferred 8.
C11('cxx11-class-constants', `
#include <stdio.h>
template<unsigned N> struct n { static const unsigned v = N; };
struct A { char c; int i; };
struct B { char c; double d; short s; };
struct V { virtual ~V() { } char c; };
struct D : A { char e; };
struct E { A a[3]; char tail; };
struct NB { char c; };
struct PB { virtual ~PB() { } };
struct MB : NB, PB { char d; };      // the polymorphic base first, as the primary: 8, not 12
union U { char c[5]; int i; };
enum Col { red, green };
template<typename T> struct pair { T first; char second; };
template<typename T, unsigned S = sizeof(T), unsigned Al = __alignof__(T)> struct box { static const unsigned size = S, align = Al; };
int main() {
  printf("%u %u %u %u %u %u %u %u\\n", n<sizeof(A)>::v, n<sizeof(B)>::v, n<sizeof(V)>::v, n<sizeof(D)>::v, n<sizeof(E)>::v, n<sizeof(U)>::v, n<sizeof(Col)>::v, n<sizeof(pair<double>)>::v);
  printf("%u %u %u %u %u %u\\n", box<A>::align, box<B>::align, box<double>::align, box<long long>::align, box<pair<short> >::size, box<char[7]>::size);
  printf("%u %u %u\\n", n<__alignof__(B)>::v, n<sizeof(int *) * 2>::v, n<sizeof(MB)>::v);
  return 0;
}
`);

// Out-of-line members of a partial specialisation: std::function<_Res(_ArgTypes...)>'s constructor template, a
// plain member, a member template and a static member each defined for the primary and for partials, and each
// instance takes its own class's (definitionSpec matches the qualifier's arguments to a partial's patterns).
C11('cxx11-partial-out-of-line', `
#include <stdio.h>
template<typename T> struct box { int who(); template<typename U> int with(U); static int n; };
template<typename T> struct box<T *> { int who(); template<typename U> int with(U); static int n; };
template<typename S> struct box<S[2]> { int who(); };
template<typename T> int box<T>::who() { return 1; }
template<typename T> int box<T *>::who() { return 2; }
template<typename Q> int box<Q[2]>::who() { return (int)sizeof(Q); }
template<typename T> template<typename U> int box<T>::with(U u) { return 10 + (int)u; }
template<typename V> template<typename W> int box<V *>::with(W w) { return 20 + (int)w + (int)sizeof(V); }
template<typename T> int box<T>::n = 100;
template<typename T> int box<T *>::n = 200;
int main() {
  box<int> a; box<char *> b; box<double[2]> c;
  printf("%d %d %d %d %d %d %d\\n", a.who(), b.who(), c.who(), a.with(1), b.with(2), box<int>::n, box<short *>::n);
  return 0;
}
`);

// The same, the way <functional> writes it: a constructor template with an unnamed defaulted parameter, defined
// outside the partial specialisation under a second template header.
C11('cxx11-partial-member-template-ctor', `
#include <stdio.h>
template<bool B, typename T = void> struct en { };
template<typename T> struct en<true, T> { typedef T type; };
template<typename S> struct fn;
template<typename R, typename... A> struct fn<R(A...)> {
  R (*p)(A...);
  template<typename F, typename = typename en<sizeof(F) == sizeof(void *), void>::type> fn(F);
  R operator()(A... a) const;
};
template<typename R, typename... A>
  template<typename F, typename>
    fn<R(A...)>::fn(F f) : p(f) { }
template<typename R, typename... A> R fn<R(A...)>::operator()(A... a) const { return p(a...); }
int twice(int x) { return 2 * x; }
int main() { fn<int(int)> f(twice); printf("%d\\n", f(21)); return 0; }
`);

// Local variables declared auto: by value (top-level const dropped), auto&, const auto&, auto&& on an lvalue and
// on a temporary, auto*.
C11('cxx11-auto-locals', `
#include <stdio.h>
struct P { int a, b; int sum() const { return a + b; } };
static P make(int x) { P p = { x, x + 1 }; return p; }
static int &pick(int *v, int i) { return v[i]; }
static int side(int &) { return 1; }
static int side(const int &) { return 2; }
int main() {
  int arr[3] = { 4, 5, 6 };
  const int c = 7;
  auto i = 3;
  auto u = 3u * 2;
  auto d = 1.5 * 2;
  auto ptr = arr;
  const auto k = c + 1;
  auto byval = c;
  byval += 1;
  auto &r = pick(arr, 1);
  r = 50;
  const auto &cr = arr[2];
  auto &&fw = arr[0];
  fw = 40;
  auto &&tmp = make(9);
  auto p = make(2);
  auto *pp = &arr[1];
  auto big = 1LL << 40;
  printf("%d %u %g %d %d %d %d %d %d %d %d %d %u %u\\n", i, u, d, ptr[1], k, byval, arr[1], cr, arr[0], tmp.sum(), p.sum(), *pp,
         (unsigned)sizeof(u), (unsigned)sizeof(big));
  const int *cp = &c;
  auto deref = *cp;
  auto elem = cr;
  printf("%d %d %d %d %d\\n", side(byval), side(k), side(cr), side(deref), side(elem));
  return 0;
}
`);

// What libstdc++ 4.9's map and shared_ptr write besides: a member defined under other names for the class
// template's parameters (stl_tree.h's _KoV), `__attribute`, an asm with `:::`, a C aggregate's default member
// initialiser in braces (PTHREAD_MUTEX_INITIALIZER), and a pointer conversion that adds const ranking below one that
// does not (_Rb_tree's _S_right(_Base_ptr) over _S_right(_Const_Base_ptr)).
C11('cxx11-libstdcxx-map-odds', `
#include <stdio.h>
// a member defined under other names for the class template's parameters (stl_tree.h's _KeyOfValue / _KoV)
template<typename Key, typename KeyOfValue> struct tree { int get(Key k); static int bias; };
template<typename K, typename KoV> int tree<K, KoV>::get(K k) { return KoV()(k) + bias; }
template<typename K, typename KoV> int tree<K, KoV>::bias = 1000;
struct twice { int operator()(int x) const { return 2 * x; } };
// g++'s other spelling, and _GLIBCXX_READ_MEM_BARRIER's empty operand sections
struct __attribute ((__aligned__(4))) tagged { int v; };
static void barrier() { __asm __volatile ("":::"memory"); }
// a default member initialiser in braces for a C aggregate (PTHREAD_MUTEX_INITIALIZER)
struct cmutex { struct { int lock, count; } in; int kind; };
struct guard { cmutex m = { { 3 } }; int n = 4; guard() { } };
// derived-to-base and to-void conversions that add const rank below those that do not (13.3.3.2/3)
struct base { int id; };
struct node : base { int payload; };
static int side(base *) { return 1; }
static int side(const base *) { return 2; }
static int raw(void *) { return 3; }
static int raw(const void *) { return 4; }
int main() {
  tree<int, twice> t;
  tagged g = { 9 };
  barrier();
  guard gd;
  node n; const node cn = n;
  printf("%d %d %d %d %d %d %d %d %d %d\\n", t.get(21), g.v, gd.m.in.lock, gd.m.in.count, gd.m.kind, gd.n, side(&n), side(&cn), raw(&n), raw(&cn));
  return 0;
}
`);

// <tuple>'s std::get: __get_helper<__i>(_Tuple_impl<__i, _Head, _Tail...>&) deduced from a tuple's BASES, each tried in
// turn, the pack taking the rest, and __i (given explicitly) checked against each rather than taken as matching.
C11('cxx11-deduce-from-base-packs', `
#include <stdio.h>
template<unsigned I, typename... E> struct impl;
template<unsigned I> struct impl<I> { };
template<unsigned I, typename H, typename... T> struct impl<I, H, T...> : impl<I + 1, T...> { H h; };
template<typename... E> struct tup : impl<0, E...> { };
template<unsigned I, typename H, typename... T> H &helper(impl<I, H, T...> &t) { return t.h; }
template<unsigned I, typename... E> auto get(tup<E...> &t) -> decltype(helper<I>(t)) { return helper<I>(t); }
int main() {
  tup<int, char, double> t;
  get<0>(t) = 4; get<1>(t) = 'q'; get<2>(t) = 2.5;
  printf("%d %c %g %d\\n", helper<0>(t), helper<1>(t), get<2>(t), (int)sizeof(helper<1>(t)));
  return 0;
}
`);

// tuple_element's partials: X<args>::type read through the template's scope sees what every specialisation
// declares (the first one defined here declares none), and a `volatile _Tp` pattern matches no type.
C11('cxx11-partial-scope-volatile', `
#include <stdio.h>
template<typename... T> struct tup { };
template<unsigned i, typename T> struct el;
template<unsigned i, typename H, typename... R> struct el<i, tup<H, R...> > : el<i - 1, tup<R...> > { };
template<typename H, typename... R> struct el<0, tup<H, R...> > { typedef H type; };
template<unsigned i, typename T> struct el<i, const T> { typedef const typename el<i, T>::type type; };
template<unsigned i, typename T> struct el<i, volatile T> { typedef volatile typename el<i, T>::type type; };
int main() {
  typedef el<0, tup<char> >::type A; A a = 'a';
  typedef el<1, tup<int, char> >::type B; B b = 'b';
  typedef el<1, const tup<int, short> >::type C; C c = 3;
  printf("%c %c %d %d\\n", a, b, c, (int)sizeof(c));
  return 0;
}
`);

// tuple's constructors: a base named by a member typedef in the initialiser list (`: _Inherited(__tail...)`), and
// packs expanded there, forwarded.
C11('cxx11-base-typedef-pack-inits', `
#include <stdio.h>
template<typename T> struct rr { typedef T type; };
template<typename T> struct rr<T &> { typedef T type; };
template<typename T> T &&fwd(typename rr<T>::type &t) { return static_cast<T &&>(t); }
template<unsigned I, typename H> struct hb {
  H h;
  hb() : h() { }
  hb(const H &x) : h(x) { }
  template<typename U> hb(U &&u) : h(fwd<U>(u)) { }
};
template<unsigned I, typename... E> struct ti;
template<unsigned I> struct ti<I> { ti() { } };
template<unsigned I, typename H, typename... T> struct ti<I, H, T...> : ti<I + 1, T...>, hb<I, H> {
  typedef ti<I + 1, T...> In; typedef hb<I, H> Ba;
  ti(const H &h, const T &...t) : In(t...), Ba(h) { }
  template<typename UH, typename... UT> ti(UH &&h, UT &&...t) : In(fwd<UT>(t)...), Ba(fwd<UH>(h)) { }
  static H &head(ti &x) { return static_cast<Ba &>(x).h; }
};
template<typename... E> struct tp : ti<0, E...> {
  typedef ti<0, E...> In;
  tp(const E &...e) : In(e...) { }
  template<typename... U> tp(U &&...u) : In(fwd<U>(u)...) { }
};
int main() {
  int k = 5;
  tp<int> a(5);
  tp<int> b(k);
  const int ck = 6;
  tp<int> c(ck);
  tp<int, char> d(7, 'z');
  printf("%d %d %d %d %c\\n", ti<0, int>::head(a), ti<0, int>::head(b), ti<0, int>::head(c), ti<0, int, char>::head(d), ti<1, char>::head(d));
  return 0;
}
`);

// Reference members built through pack expansions in initialiser lists (tuple<const int&>).
C11('cxx11-reference-members-packs', `
#include <stdio.h>
template<typename H> struct head { H h; constexpr head() : h() { } constexpr head(const H &x) : h(x) { } };
template<typename H> struct impl : head<H> { constexpr impl(const H &x) : head<H>(x) { } static H &get(impl &t) { return t.h; } };
template<typename... E> struct tup : impl<E...> { constexpr tup(const E &...e) : impl<E...>(e...) { } };
struct plain { const int &r; plain(const int &x) : r(x) { } };
int main() {
  int k = 7;
  head<const int &> a(k);
  impl<const int &> b(k);
  tup<const int &> c(k);
  plain p(k);
  k = 9;
  printf("%d %d %d %d\\n", a.h, impl<const int &>::get(b), impl<const int &>::get(c), p.r);
  return 0;
}
`);

// Two packs deduced in one function template, each from its own class argument: pair's piecewise constructor,
// template<typename... _Args1, typename... _Args2> -- the first kept whole through instantiation (mangled J...E).
C11('cxx11-two-packs', `
#include <stdio.h>
template<typename... T> struct tp { };
struct pw { };
template<typename... A, typename... B> int count(pw, tp<A...>, tp<B...>) { return sizeof...(A) * 10 + sizeof...(B); }
struct P { template<typename... A, typename... B> P(pw, tp<A...>, tp<B...>) : n(sizeof...(A) * 10 + sizeof...(B)) { } int n; };
int main() {
  pw w; tp<int, char> x; tp<> y; P p(w, x, y);
  printf("%d %d\\n", count(pw(), tp<int>(), tp<char, char, int>()), p.n);
  return 0;
}
`);

// An xvalue (std::forward's, a call returning T&&) binds to T&& and to const T&, never to T& (8.5.3/5).
C11('cxx11-xvalue-binding', `
#include <stdio.h>
template<typename T> struct rr { typedef T type; };
template<typename T> struct rr<T &> { typedef T type; };
template<typename T> T &&fwd(typename rr<T>::type &t) { return static_cast<T &&>(t); }
template<typename H> struct hb {
  H h;
  hb(const H &x) : h(x) { }
  template<typename U> hb(U &&u) : h(fwd<U>(u)) { }
};
static int which(int &) { return 1; }
static int which(int &&) { return 2; }
static int other(int &) { return 1; }
static int other(const int &) { return 3; }
int main() {
  int k = 5;
  hb<int &&> a(fwd<int>(k));
  hb<int &> b(k);
  a.h = 6;
  printf("%d %d %d %d %d %d\\n", k, b.h, which(fwd<int>(k)), which(k), other(fwd<int>(k)), other(k));
  return 0;
}
`);

// Delegating constructors (12.6.2/6), a constructor template among the targets.
C11('cxx11-delegating-ctors', `
#include <stdio.h>
struct B { int b; B(int x) : b(x) { } };
struct P : B {
  int x, y;
  P(int a, int c) : B(a + c), x(a), y(c) { printf("target "); }
  P(int a) : P(a, 2 * a) { printf("delegating "); }
  P() : P(1) { }
  template<typename T> P(T *t) : P(*t, 0) { }
};
int main() { P p(3); P q; int v = 9; P r(&v); printf("| %d %d %d %d %d %d %d %d %d\\n", p.b, p.x, p.y, q.b, q.x, q.y, r.b, r.x, r.y); return 0; }
`);

// The implicit copy constructor competes when the class declares only constructor templates (_Tuple_impl<_Idx>).
C11('cxx11-implicit-copy-with-ctor-templates', `
#include <stdio.h>
template<typename T> T &&mv(T &t) { return static_cast<T &&>(t); }
struct empty { empty() { } template<typename A> empty(A *, const A &) { } };
struct holder : empty {
  int v;
  holder(int x) : v(x) { }
  holder(holder &&o) : empty(mv(static_cast<empty &>(o))), v(o.v + 100) { }
};
int main() { holder a(5); holder b(mv(a)); printf("%d %d\\n", a.v, b.v); return 0; }
`);

// A lambda that captures this (hashtable.h's operator=): `this` and the unqualified members of the enclosing object
// in its body are that object's, while the captures stay the closure's own.
C11('cxx11-lambda-this', `
#include <stdio.h>
template<typename F> int apply(F f, int x) { return f(x); }
struct Acc {
  int base, hits;
  Acc() : base(10), hits(0) { }
  int bump(int v) { ++hits; return base + v; }
  int run(int k) const;
  int all(int k) {
    int scale = 3;
    int a = apply([this](int v) { return this->bump(v); }, k);
    int b = apply([this, scale](int v) { return bump(v) * scale + base; }, k);
    int c = apply([&scale, this](int v) { scale = hits; return v + base; }, k);
    return a * 10000 + b * 100 + c + scale * 1000000;
  }
};
int Acc::run(int k) const { return apply([this](int v) { return base * v; }, k); }
int main() { Acc a; int x = a.all(2); printf("%d %d %d\\n", x, a.run(4), a.hits); return 0; }
`);

// A class defined in a namespace hides a template of its name from an enclosing one: std::__detail::_Select1st
// beside the template std::_Select1st.
C11('cxx11-class-hides-outer-template', `
#include <stdio.h>
namespace sd {
  template<typename P> struct sel { int f() const { return 1; } };
  namespace det { struct sel { int f() const { return 2; } }; }
  template<typename S> struct tab { int go() { return S().f(); } };
  namespace det { typedef tab<sel> T2; }
  typedef tab<det::sel> T1;
  typedef tab<sel<int> > T0;
}
int main() { printf("%d %d %d\\n", sd::T0().go(), sd::T1().go(), sd::det::T2().go()); return 0; }
`);

// <bits/cpp_type_traits.h>'s __traitor: a functional cast bool(X::v) folds as a constant, and a value given to a
// bool template parameter is converted to it (2 is true).
C11('cxx11-fcast-constant-bool-param', `
#include <stdio.h>
template<bool> struct tt { typedef int type; };
template<> struct tt<true> { typedef char type; };
struct A { enum { v = 2 }; }; struct B { enum { v = 0 }; };
template<class S, class T> struct tr { enum { v = bool(S::v) || bool(T::v) }; typedef typename tt<v>::type type; };
template<class S> struct tr1 { enum { v = S::v }; typedef typename tt<v>::type type; };
int main() { printf("%d %d %d %d %d %d\\n", (int)sizeof(tr<A, B>::type), (int)sizeof(tr<B, B>::type), (int)tr<A, B>::v, (int)sizeof(tr1<A>::type), (int)bool(A::v), (int)(bool)A::v); return 0; }
`);

// <random>'s mt19937_64: template value arguments past 2^53, kept exact with their type, matched against an explicit
// specialisation, folded in the instance.
C11('cxx11-template-values-64bit', `
#include <stdio.h>
template<typename U, U a, U b> struct E { static U lo() { return a; } static U hi() { return b ^ a; } enum { top = (int)(a >> 60) }; };
typedef E<unsigned long long, 0xb5026f5aa96619e9ULL, 0x5555555555555555ULL> E64;
template<long long v> struct S { static long long get() { return v; } };
template<unsigned long long v> struct W { static int same() { return 1; } };
template<> struct W<0xffffffffffffffffULL> { static int same() { return 2; } };
int main() {
  printf("%llx %llx %d %lld %d %d %d\\n", E64::lo(), E64::hi(), (int)E64::top, S<-9007199254740993LL>::get(), W<-1ULL>::same(), W<0xffffffffffffffffULL>::same(), W<5>::same());
  return 0;
}
`);

// std::__addressof: reinterpret_cast and const_cast to a reference name the object at its address, never a converted copy.
C11('cxx11-reference-casts-in-place', `
#include <stdio.h>
template<typename T> T *addr1(T &r) { return reinterpret_cast<T *>(&const_cast<char &>(reinterpret_cast<const volatile char &>(r))); }
template<typename T> T *addr2(T &r) { return reinterpret_cast<T *>(&const_cast<char &>(reinterpret_cast<const char &>(r))); }
template<typename T> T *addr3(T &r) { return reinterpret_cast<T *>(&reinterpret_cast<char &>(r)); }
int main() {
  int x = 1, y = 2, z = 3;
  *addr1(x) = 10; *addr2(y) = 20; *addr3(z) = 30;
  printf("%d %d %d %d\\n", x, y, z, (int)(addr1(x) == &x));
  return 0;
}
`);

// The range-based for over class iterators and over a class temporary, lowered as 6.5.4 spells it out.
C11('cxx11-range-for-class-iterators', `
#include <stdio.h>
struct It { int *p; int &operator*() const { return *p; } It &operator++() { ++p; return *this; } bool operator!=(const It &o) const { return p != o.p; } };
struct Box { int a[4]; It begin() { It i = {a}; return i; } It end() { It i = {a + 4}; return i; } };
struct Tmp { int a[3]; static int dead; ~Tmp() { ++dead; } int *begin() { return a; } int *end() { return a + 3; } };
int Tmp::dead = 0;
static Tmp make() { Tmp t = {{4, 5, 6}}; return t; }
int main() {
  Box b = {{1, 2, 3, 4}};
  int s = 0;
  for (int &x : b) x *= 2;
  for (auto x : b) s += x;
  int u = 0, seen = -1;
  for (int x : make()) { if (seen < 0) seen = Tmp::dead; u += x; }
  int arr[3] = {7, 8, 9}, w = 0;
  for (const auto &x : arr) w += x;
  printf("%d %d %d %d %d\\n", s, u, seen, Tmp::dead, w);
  return 0;
}
`);

// std::initializer_list: list constructors first, defaulted extra parameters, elements built in place and destroyed
// once, a variable's array living as long as it, T{...} expressions.
C11('cxx11-initializer-list', `
#include <stdio.h>
namespace std {
  typedef unsigned int size_t;
  template<class E> class initializer_list {
    const E *_M_array; size_t _M_len;
    initializer_list(const E *a, size_t l) : _M_array(a), _M_len(l) { }
  public:
    initializer_list() : _M_array(0), _M_len(0) { }
    size_t size() const { return _M_len; }
    const E *begin() const { return _M_array; }
    const E *end() const { return _M_array + _M_len; }
  };
}
struct Str { char c; static int live; Str(char x) : c(x) { ++live; } Str(const Str &o) : c(o.c) { ++live; } ~Str() { --live; } };
int Str::live = 0;
struct Vec {
  int n, sum;
  Vec(int a, int b) : n(-a), sum(b) { }
  Vec(std::initializer_list<int> l, int bias = 1000) : n((int)l.size()), sum(bias) { for (const int *p = l.begin(); p != l.end(); ++p) sum += *p; }
};
struct Pt { int x, y; };
struct Strs { int n; char first; Strs(std::initializer_list<Str> l) : n((int)l.size()), first(l.begin()->c) { } };
static int total(std::initializer_list<double> l) { double s = 0; for (const double *p = l.begin(); p != l.end(); ++p) s += *p; return (int)(s * 10); }
int main() {
  Vec a = {1, 2, 3}; Vec b{4, 5}; Vec c(4, 5); Vec d = Vec{7};
  Pt p = Pt{3, 4};
  int during = 0;
  { Strs s = {'x', 'y'}; during = Str::live; printf("%d %c ", s.n, s.first); }
  int kept = 0;
  { std::initializer_list<Str> ls = {'a', 'b', 'c'}; kept = Str::live * 10 + (int)ls.size(); }
  printf("kept %d after %d ", kept, Str::live);
  std::initializer_list<int> l = {9, 8, 7};
  int l2 = 0; for (const int *q = l.begin(); q != l.end(); ++q) l2 = l2 * 10 + *q;
  printf("%d %d | %d %d | %d %d | %d %d | %d %d | %d %d %d %d\\n", a.n, a.sum, b.n, b.sum, c.n, c.sum, d.n, d.sum, p.x, p.y, total({1.5, 2.5}), l2, during, Str::live);
  return 0;
}
`);

// <utility>'s tuple_element<0, std::pair<...>>: a partial specialisation whose pattern is a qualified template-id,
// and a type spelt from the global namespace (::ns::pr) in a declaration.
C11('cxx11-qualified-patterns', `
#include <stdio.h>
namespace ns {
  template<class A, class B> struct pr { A a; B b; };
  template<unsigned i, class T> struct el;
  template<class A, class B> struct el<0, ns::pr<A, B> > { typedef A type; };
  template<class A, class B> struct el<1, ::ns::pr<A, B> > { typedef B type; };
}
int main() {
  ns::el<0, ns::pr<char, double> >::type x = 'q';
  ns::el<1, ns::pr<char, double> >::type y = 2.5;
  printf("%c %g %d %d\\n", x, y, (int)sizeof(x), (int)sizeof(y));
  return 0;
}
`);

// A global-qualified type beginning a declaration statement.
C11('cxx11-global-qualified-declaration', `
#include <stdio.h>
namespace ns { template<class A> struct box { A a; }; }
template<class T> struct id { typedef T type; };
int main() { id< ::ns::box<int> >::type b; b.a = 3; ::ns::box<char> c; c.a = 'z'; printf("%d %c %d\\n", b.a, c.a, (int)sizeof(id< ::ns::box<double> >::type)); return 0; }
`);

// C99's <math.h> forms <cmath> names: __builtin_ceil/floor, float forms derived from the double ones, double_t.
C11('cxx11-c99-math-forms', `
#include <stdio.h>
#include <math.h>
int main() {
  double_t d = 2.75; float_t f = 1.25f;
  printf("%g %g %g %g %g %g %g %d %ld\\n", __builtin_ceil(d), __builtin_floor(-d), (double)__builtin_ceilf(f), (double)acoshf(2.0f), (double)hypotf(3.0f, 4.0f),
         (double)__builtin_sqrtf(2.0f), (double)expm1f(1e-3f), ilogbf(1024.0f), lroundf(2.5f));
  printf("%g %g %d\\n", (double)__builtin_hypotf(5.0f, 12.0f), __builtin_trunc(-2.5), (int)__builtin_lround(3.5));
  return 0;
}
`);

// A parenthesised group inside a typedef's template arguments is an expression, not a declarator (<ratio>'s __safe_multiply<(_R1::num / __gcd1), ...>).
C11('cxx11-typedef-group-in-template-args', `
#include <stdio.h>
template<long a, long b> struct mul { static const long value = a * b; };
template<long n, long d> struct rat { static const long num = n, den = d; };
template<class R1, class R2> struct rmul {
  static const long g = 1;
  typedef rat<mul<(R1::num / g), (R2::num / g)>::value, mul<(R1::den), R2::den>::value> type;
};
int main() { typedef rmul<rat<2, 3>, rat<5, 7> >::type T; printf("%ld %ld\\n", T::num, T::den); return 0; }
`);

// Bases and members list-initialised in a mem-initialiser list, `: Flag{ init(b) }, n{4}, arr{5, 6}` (<atomic>'s atomic_flag).
C11('cxx11-braced-mem-initialisers', `
#include <stdio.h>
struct Flag { int v; };
struct Pt { int x, y; Pt(int a, int b) : x(a * 10), y(b) { } };
struct AtomicFlag : Flag {
  int n; Pt p; int arr[3]; double d;
  static int init(bool b) { return b ? 7 : 3; }
  AtomicFlag(bool b) : Flag{ init(b) }, n{4}, p{1, 2}, arr{5, 6}, d{} { }
};
int main() { AtomicFlag f(true), g(false); printf("%d %d %d %d %d %d %d %g %d\\n", f.v, f.n, f.p.x, f.p.y, f.arr[0], f.arr[1], f.arr[2], f.d, g.v); return 0; }
`);

// An inline namespace's members are the enclosing namespace's too (<chrono>'s inline namespace _V2).
C11('cxx11-inline-namespace', `
#include <stdio.h>
namespace lib {
  inline namespace v2 { struct clock { static int now() { return 42; } }; template<class T> T twice(T x) { return x + x; } int ver = 2; }
  namespace v1 { int ver = 1; }
}
int main() { printf("%d %d %d %d %d\\n", lib::clock::now(), lib::v2::clock::now(), lib::twice(4), lib::ver, lib::v1::ver); return 0; }
`);

// A base's lookup does not reach the scope the base was declared in (locale::facet's locale::ctype beside the ctype template).
C11('cxx11-base-lookup-stays-in-base', `
#include <stdio.h>
namespace sd {
  template<typename C> struct ct { C v; ct() : v(9) { } };
  class loc {
  public:
    static const int ct = 1;
    class facet;
  };
  class loc::facet { public: int f; };
  template<typename C> struct cache : public loc::facet { int fill(); };
  template<typename C> int cache<C>::fill() { const ct<C> &c = ct<C>(); return c.v; }
}
int main() { sd::cache<int> c; printf("%d %d\\n", c.fill(), sd::loc::ct); return 0; }
`);

// `template<> np<char>::~np();` and `template<> int np<char>::get() const;` make those members the instance's own, defined later.
C11('cxx11-explicit-member-specialisation', `
#include <stdio.h>
template<typename C> struct np { int *d; np() : d(new int(1)) { } ~np(); int get() const; };
template<> np<char>::~np();
template<> int np<char>::get() const;
template<typename C> np<C>::~np() { printf("generic\\n"); delete d; }
template<typename C> int np<C>::get() const { return 1; }
int main() { { np<char> a; printf("%d\\n", a.get()); } { np<int> b; printf("%d\\n", b.get()); } return 0; }
template<> np<char>::~np() { printf("char\\n"); delete d; }
template<> int np<char>::get() const { return 2; }
`);

// enum class: its own scope, int by default or its base, no implicit conversion to an integer, overloads told apart.
C11('cxx11-scoped-enums', `
#include <stdio.h>
enum class errc { a = 3, b, c = 10 };
enum class small : unsigned char { x = 200, y };
enum struct fwd;
enum struct fwd { p = -1, q };
enum plain { a = 7, b };
void show(int v) { printf("int %d\\n", v); }
void show(errc e) { printf("errc %d\\n", static_cast<int>(e)); }
const char *pick(int) { return "int"; }
const char *pick(...) { return "ellipsis"; }
struct W { enum class K { one = 1, two } k; W() : k(K::two) { } };
int main() {
  errc e = errc::b;
  small s = small::y;
  show(e); show(a); show(plain::b);
  switch (e) { case errc::a: printf("A\\n"); break; case errc::b: printf("B\\n"); break; default: break; }
  W w;
  printf("%d %d %d %d %d\\n", (int)sizeof(errc), (int)sizeof(small), (int)s, static_cast<int>(fwd::p), (int)w.k);
  printf("%d %d\\n", e == errc::b, e < errc::c);
  printf("%s %s\\n", pick(errc::a), pick(a));
  return 0;
}
`);

// A nested class of a class template defined outside it, `class os<C, Tr>::sentry { ... }`, made in each instance (<ostream>).
C11('cxx11-nested-class-of-template-out-of-line', `
#include <stdio.h>
template<typename C, typename Tr> class os {
public:
  int state;
  class sentry;
  friend class sentry;
  os() : state(5) { }
  int put(C c);
};
template<typename C, typename Tr> class os<C, Tr>::sentry {
  bool ok; os<C, Tr> &o;
public:
  explicit sentry(os<C, Tr> &s) : ok(s.state > 0), o(s) { o.state++; }
  ~sentry() { o.state += 10; }
  operator bool() const { return ok; }
};
template<typename C, typename Tr> int os<C, Tr>::put(C c) { sentry s(*this); if (s) return c + state; return -1; }
struct tr { };
int main() { os<char, tr> o; int r = o.put(1); printf("%d %d\\n", r, o.state); return 0; }
`);

// A class's own members named by qualified name in its body, `clk::duration`, `sizeof(clk::rep)` (<chrono>'s system_clock).
C11('cxx11-lookup-into-class-being-defined', `
#include <stdio.h>
struct dur { static int min() { return -5; } };
struct clk {
  typedef dur duration;
  typedef int rep;
  static int lo() { return clk::duration::min(); }
  static clk::rep now() { return 42; }
  clk::rep field;
  char pad[sizeof(clk::rep) * 2];
  static const int N = 3;
  char more[clk::N + 1];
};
int main() { clk c; c.field = clk::now(); printf("%d %d %d %d\\n", c.field, clk::lo(), (int)sizeof(c.pad), (int)sizeof(c.more)); return 0; }
`);

// `enum video::E_VT tp` as a parameter (Irrlicht's types in SuperTuxKart's glwrap.hpp).
C11('cxx11-qualified-elaborated-enum', `
#include <stdio.h>
namespace video { enum E_VT { STD = 0, TWO, TAN }; }
struct U { static int bind(enum video::E_VT tp) { return tp == video::TAN ? 7 : (int)tp; } };
int main() { enum video::E_VT v = video::TWO; printf("%d %d\\n", U::bind(v), U::bind(video::TAN)); return 0; }
`);

// A data member declared below the bodies that use it hides an outer type of its name there too (Irrlicht's Material, Color).
C11('cxx11-member-hides-outer-type-above-it', `
#include <stdio.h>
class Material { public: int m; };
class Color { public: int c; };
namespace video { struct SMaterial { int id; }; struct SColor { int v; SColor(int x) : v(x) { } }; }
struct Buf {
  const video::SMaterial &getMaterial() const { return Material; }
  int col() const { return Color.v * 2; }
  Buf() : Color(21) { Material.id = 5; }
  video::SMaterial Material;
  video::SColor Color;
};
int main() { Buf b; Material m; m.m = 1; printf("%d %d %d\\n", b.getMaterial().id, b.col(), m.m); return 0; }
`);

// A destructor and a default constructor defaulted outside the class (<thread>'s _Impl_base).
C11('cxx11-defaulted-outside-class', `
#include <stdio.h>
struct Str { int n; Str() : n(3) { } ~Str() { printf("~Str %d\\n", n); } };
struct Base { virtual ~Base(); Str s; Base(); };
inline Base::~Base() = default;
Base::Base() = default;
struct D : Base { ~D() { printf("~D\\n"); } };
int main() { { D d; printf("%d\\n", d.s.n); } Base *b = new D; delete b; return 0; }
`);

// u8, u and U literals and universal character names: element types, sizes, surrogate pairs, UTF-8.
C11('cxx11-unicode-literals', `
#include <stdio.h>
#include <string.h>
static const char32_t *empty() { return U""; }
int main() {
  const char32_t *s = U"h\\u00e9\\U0001F600!";
  const char16_t *t = u"a\\u00e9\\U0001F600";
  const char *e = u8"caf\\u00e9";
  char16_t c = u'x'; char32_t d = U'\\u00e9';
  printf("%d %d %d %d\\n", (int)sizeof(U"ab"), (int)sizeof(u"ab"), (int)sizeof(u8"ab"), (int)sizeof(u"\\U0001F600"));
  printf("%x %x %x %x %x | %x %x %x %x %x\\n", s[0], s[1], s[2], s[3], s[4], t[0], t[1], t[2], t[3], t[4]);
  printf("%d %d %d %d\\n", (int)strlen(e), (unsigned char)e[3], c, d);
  printf("%d %d\\n", empty()[0], (int)sizeof(L"h\\u00e9"));
  return 0;
}
`);

// `template <void (*fp)(void)>` given a function, with and without &, called in the instance (AngelScript's wrappers).
C11('cxx11-function-pointer-template-parameter', `
#include <stdio.h>
static void hello() { printf("hello\\n"); }
static int twice(int x) { return 2 * x; }
template <typename T> struct Wrapper { };
template <> struct Wrapper<void (*)(void)> {
  template <void (*fp)(void)> static void f(int gen) { printf("gen %d: ", gen); fp(); }
};
template <int (*g)(int)> int call(int v) { return g(v) + 1; }
int main() { Wrapper<void (*)(void)>::f<&hello>(3); Wrapper<void (*)(void)>::f<hello>(4); printf("%d\\n", call<twice>(20)); return 0; }
`);

// A member function template called with explicit arguments from bodies above it and from its own (SuperTuxKart's Util::createVector).
C11('cxx11-member-template-called-above-declaration', `
#include <stdio.h>
struct Bag { int v[8]; int n; Bag() : n(0) { } void push(int x) { v[n++] = x; } };
class Util {
public:
    template <typename T, typename... Args>
    static Bag make(T t, Args... args) { Bag b; populate<T>(b, t, args...); return b; }
private:
    template <typename T>
    static void populate(Bag &b) { }
    template <typename T, typename... Args>
    static void populate(Bag &b, T t, Args... args) { b.push(t); populate<T>(b, args...); }
};
int main() { Bag b = Util::make(3, 4, 5); printf("%d %d %d %d\\n", b.n, b.v[0], b.v[1], b.v[2]); return 0; }
`);

// `auto cp = [x, y] { ... };`: one closure class, though the initialiser is typed twice.
C11('cxx11-auto-capturing-lambda', `
#include <stdio.h>
int main() { int x = 1, y = 2; auto cp = [x, y]() { return x + y; }; x = 100; printf("%d %d\\n", cp(), x); return 0; }
`);

// [&], [=], [=, &local] with mutable: the variables the body names, and the enclosing object for its members.
C11('cxx11-lambda-capture-defaults', `
#include <stdio.h>

static int g = 100;
struct Obj {
  int m = 7;
  int run(int k) {
    int local = 3;
    auto f = [&]() { local += k; m += 1; return local + m + g; };
    auto h = [=]() { return local * 10 + m + k; };
    int a = f();
    int b = h();
    local = 50;
    int c = h();
    auto mix = [=, &local](int z) mutable { local += z; k += 1; return k; };
    int d = mix(5);
    return a * 1000000 + b * 1000 + c + d * 0 + local * 0;
  }
};
int main() {
  Obj o; int r = o.run(4);
  int x = 1, y = 2;
  auto f = [&](int v) { x += v; return x * y; };
  int s = f(3) + f(1);
  auto cp = [=]() { return x + y; };
  x = 100;
  printf("%d %d %d %d %d\\n", r, s, x, cp(), o.m);
  return 0;
}
`);

// A capturing lambda in a function template: a closure class per instance.
C11('cxx11-capturing-lambda-in-function-template', `
#include <stdio.h>
template<typename T> T apply(T v) { T k = v; auto f = [k](T z) { return k + z; }; auto g = [&k]() { k = k * 2; }; g(); return f(v) + k; }
int main() { printf("%d %g %d\\n", apply(3), apply(1.5), apply<char>(2)); return 0; }
`);

// Member template overloads defined outside the class under other parameter names, their bodies looked up more
// than once (basic_string's two _S_construct: _FwdIterator declared, _InIterator defined, reached from <sstream>).
C11('cxx11-member-template-definitions-renamed', `
#include <stdio.h>
struct in_tag { }; struct fwd_tag : in_tag { }; struct ra_tag : fwd_tag { };
template <class C> struct str {
  template <class In> static int build(In b, In e, in_tag);
  template <class Fwd> static int build(Fwd b, Fwd e, fwd_tag);
  template <class It> static int make(It b, It e) { return build(b, e, ra_tag()); }
  int size() const;
  int twice() const;
  int n;
};
// The definitions call their parameter In, as the declarations do not.
template <class C> template <class In> int str<C>::build(In b, In e, in_tag) { return 1; }
template <class C> template <class In> int str<C>::build(In b, In e, fwd_tag) { return (int)(e - b) + 10; }
template <class C> int str<C>::size() const { return n; }
template <class C> int str<C>::twice() const { return 2 * n; }
int main() {
  char x[4]; str<char> s; s.n = 3;
  printf("%d %d", s.size(), str<char>::make(x, x + 2));
  printf(" %d %d\\n", s.twice(), str<char>::make((const char *)x, (const char *)x + 3));
  return 0;
}
`);

// typeid of a polymorphic lvalue names the complete object's class, through a secondary base too; a pointer's operand stays unevaluated.
C11('cxx11-typeid-dynamic-type', `
#include <typeinfo>
#include <stdio.h>
struct Widget { virtual ~Widget() { } int id; };
struct Button : Widget { };
struct Other { virtual void f() { } };
struct Label : Other, Widget { };
static int evals;
Widget *next(Widget *w) { evals++; return w; }
int main() {
  Button b; Label l; Widget w;
  Widget *p = &b, *q = &l, *r = &w;
  printf("%s %s %s %s\\n", typeid(*p).name(), typeid(*q).name(), typeid(*r).name(), typeid(Widget).name());
  printf("%d %d %d\\n", typeid(*p) == typeid(Button), typeid(*q) == typeid(Label), typeid(*p) == typeid(*q));
  printf("%s\\n", typeid(*next(p)).name());
  // A pointer is not polymorphic: its operand is not evaluated.
  int before = evals;
  const char *n2 = typeid(next(p)).name();
  printf("%s %d\\n", n2, evals - before);
  const Widget &cr = l;
  printf("%s\\n", typeid(cr).name());
  return 0;
}
`);

// A std::type_info laid out as libstdc++'s, a table pointer before __name: typeid's objects fill the name, not the pointer.
C11('cxx11-typeid-type-info-with-vptr', `
#include <stdio.h>
#include <string.h>
// std::type_info as libstdc++ declares it: a table pointer before the name.
namespace std {
  class type_info {
  public:
    virtual ~type_info();
    const char *name() const { return __name[0] == '*' ? __name + 1 : __name; }
    bool operator==(const type_info &o) const { return __name == o.__name || strcmp(__name, o.__name) == 0; }
  protected:
    const char *__name;
  };
}
struct Shape { virtual ~Shape() { } };
struct Circle : Shape { };
int main() {
  Circle c; Shape *s = &c;
  printf("%s %s %s\\n", typeid(int).name(), typeid(Shape).name(), typeid(*s).name());
  printf("%d %d\\n", typeid(*s) == typeid(Circle), typeid(*s) == typeid(Shape));
  return 0;
}
`);

// `using base::operator T;` (<atomic>): the base's conversion stays a candidate; one of the class's own to the same type wins.
C11('cxx11-using-base-conversion', `
#include <stdio.h>
template <class T> struct base {
  T v;
  operator T() const { return v; }
  operator bool() const { return v != 0; }
};
struct Int : base<int> {
  typedef int integral;
  typedef base<int> base_type;
  Int(int i) { v = i; }
  using base_type::operator integral;
};
struct Flag : base<int> {
  Flag(int i) { v = i; }
  using base<int>::operator bool;
  operator bool() const { return v > 10; }   // its own hides the base's
};
int main() {
  Int a(7); int x = a;
  Flag f(5);
  printf("%d %d %d\\n", x, (int)a * 2, f ? 1 : 0);
  return 0;
}
`);

// An enumeration with a fixed base declared opaque again after its definition is the same type (SuperTuxKart's ProcessType).
C11('cxx11-enum-redeclared-opaque', `
#include <stdio.h>
enum Kind : unsigned char { K_NONE, K_ONE, K_TWO };
enum Kind : unsigned char;
enum class Mode : short;
enum class Mode : short { A = 3, B };
enum class Mode : short;
Kind pick(Kind k) { return k == K_NONE ? K_TWO : k; }
int main() {
  Kind k = pick(K_NONE);
  Mode m = Mode::B;
  printf("%d %d %d %d\\n", (int)k, (int)sizeof(Kind), (int)m, (int)sizeof(Mode));
  return 0;
}
`);

// `if (Ref r = lookup())`: the object constructed once, tested by its explicit operator bool, destroyed after either branch; switch too.
C11('cxx11-class-object-declared-in-condition', `
#include <stdio.h>
static int live;
struct Ref {
  int *p;
  Ref(int *q) : p(q) { live++; printf("make %d\\n", q ? *q : -1); }
  Ref(const Ref &o) : p(o.p) { live++; }
  ~Ref() { live--; printf("drop %d\\n", p ? *p : -1); }
  explicit operator bool() const { return p != 0; }
};
Ref lookup(int *q) { return Ref(q); }
int main() {
  int a = 4;
  if (Ref r = lookup(&a)) printf("then %d live %d\\n", *r.p, live);
  else printf("else\\n");
  if (Ref r = lookup(0)) printf("then\\n");
  else printf("else live %d\\n", live);
  switch (int k = a * 2) { case 8: printf("eight %d\\n", k); break; default: printf("other\\n"); }
  printf("live %d\\n", live);
  return 0;
}
`);

// __builtin_va_list/va_start/va_arg/va_copy/va_end and __builtin_vsnprintf without <stdarg.h> (libstdc++'s c++locale.h); two variables in one declaration.
C11('cxx11-gcc-va-builtins', `
#include <stdio.h>
static int sum(int n, ...) {
  __builtin_va_list ap, cp; int s = 0, i;
  __builtin_va_start(ap, n);
  __builtin_va_copy(cp, ap);
  for (i = 0; i < n; i++) s += __builtin_va_arg(ap, int);
  s += 100 * __builtin_va_arg(cp, int);
  __builtin_va_end(cp);
  __builtin_va_end(ap);
  return s;
}
static int fmt(char *out, unsigned size, const char *f, ...) {
  __builtin_va_list ap; int r;
  __builtin_va_start(ap, f);
  r = __builtin_vsnprintf(out, size, f, ap);
  __builtin_va_end(ap);
  return r;
}
int main(void) {
  char b[32];
  int r = fmt(b, sizeof b, "%d-%s-%.2f", 7, "x", 1.5);
  printf("%d %d %s\\n", sum(3, 4, 5, 6), r, b);
  return 0;
}
`);

// ?: between classes: an explicit operator bool is no way to int (shared_ptr and NULL meet at shared_ptr), and a
// derived class meets its base at the base, an lvalue if both are (Vec3 and btVector3).
C11('cxx11-conditional-class-operands', `
#include <stdio.h>

typedef decltype(nullptr) nullptr_t;
struct Info { int v; };
struct Ptr {
  Info *p;
  Ptr() : p(0) {}
  Ptr(nullptr_t) : p(0) {}
  explicit Ptr(Info *q) : p(q) {}
  explicit operator bool() const { return p != 0; }
};
struct Base { float x, y; Base(float a, float b) : x(a), y(b) {} };
struct Derived : Base { Derived(const Base &b) : Base(b) {} };

Ptr pick(bool on, const Ptr &p) { return on ? p : 0; }
const Derived &red() { static Derived d(Base(1, 2)); return d; }
const Base &held() { static Base b(3, 4); return b; }
Derived where(int h) { Derived pos = h == -1 ? red() : held(); return pos; }
const Base *addr(int h) { return &(h ? red() : held()); }

int main() {
  Info i = { 7 };
  Ptr p(&i);
  Ptr a = pick(true, p), b = pick(false, p);
  Derived w1 = where(-1), w2 = where(0);
  printf("%d %d %d / %g %g %g %g / %d %d\\n", a ? a.p->v : -1, b ? 1 : 0, !b, w1.x, w1.y, w2.x, w2.y,
         addr(1) == &red(), addr(0) == &held());
  return 0;
}
`);

// `Base::operator=(x)` calling a base's implicit assignment (hashtable.h's __hashtable_base::operator=).
C11('cxx11-base-implicit-assign-call', `
#include <stdio.h>

struct Counted { int n; Counted() : n(0) {} Counted &operator=(const Counted &o) { n = o.n + 100; return *this; } };
struct Part { int a, b; Counted c; };
struct Plain { int x; };
struct Whole : Plain, Part {
  int own;
  Whole &operator=(const Whole &o) {
    Part::operator=(o);
    Plain::operator=(o).x += 1;
    own = -1;
    return *this;
  }
};

int main() {
  Whole w, v;
  v.x = 4; v.a = 5; v.b = 6; v.c.n = 7; v.own = 8;
  w.own = 0;
  w = v;
  printf("%d %d %d %d %d\\n", w.x, w.a, w.b, w.c.n, w.own);
  return 0;
}
`);

// `return { {..}, {..} };`: the result and each braced item list-initialised, the initializer-list constructors
// first (vector<vector<int>> in STK's emoji keyboard).
C11('cxx11-nested-list-return', `
#include <stdio.h>
namespace std {
  typedef unsigned int size_t;
  template<class E> class initializer_list {
    const E *_M_array; size_t _M_len;
    initializer_list(const E *a, size_t l) : _M_array(a), _M_len(l) { }
  public:
    initializer_list() : _M_array(0), _M_len(0) { }
    size_t size() const { return _M_len; }
    const E *begin() const { return _M_array; }
    const E *end() const { return _M_array + _M_len; }
  };
}
// vector's shape: a count-and-value constructor beside the list one, and a move constructor.
struct Row {
  int n, sum;
  Row() : n(0), sum(0) {}
  Row(int count, int value) : n(count), sum(count * value) {}
  Row(std::initializer_list<int> l) : n((int)l.size()), sum(0) { for (const int *p = l.begin(); p != l.end(); ++p) sum += *p; }
  Row(const Row &o) : n(o.n), sum(o.sum) {}
  Row(Row &&o) : n(o.n), sum(o.sum) { o.n = -1; }
};
struct Grid {
  int rows, cells, total;
  Grid(std::initializer_list<Row> l) : rows((int)l.size()), cells(0), total(0) {
    for (const Row *r = l.begin(); r != l.end(); ++r) { cells += r->n; total += r->sum; }
  }
  Grid(const Grid &o) : rows(o.rows), cells(o.cells), total(o.total) {}
  Grid(Grid &&o) : rows(o.rows), cells(o.cells), total(o.total) { o.rows = -1; }
};
Grid layout() { return { {2, 2, 2}, {1, 5}, {3} }; }
Row pair() { return {4, 9}; }

int main() {
  Grid g = layout();
  Row r = pair();
  printf("%d %d %d / %d %d\\n", g.rows, g.cells, g.total, r.n, r.sum);
  return 0;
}
`);

// static_cast<T>(xvalue of T) is T(x): the move constructor, the copy being deleted (unique_ptr in <type_traits>).
C11('cxx11-cast-of-xvalue-moves', `
#include <stdio.h>

struct M {
  int v;
  M(int x) : v(x) {}
  M(const M &) = delete;
  M(M &&o) noexcept : v(o.v) { o.v = 0; }
};
template <class T> T &&declval_();
M &&moved(M &m) { return static_cast<M &&>(m); }

int main() {
  M a(5);
  M b = static_cast<M>(moved(a));
  printf("%d %d %d\\n", (int)noexcept(static_cast<M>(declval_<M>())), b.v, a.v);
  return 0;
}
`);

// Unary + of a pointer or an array (5.3.1/7): STK's `tab =+ "    ";`, a typo that is still C++.
C11('cxx-unary-plus-pointer', `
#include <stdio.h>
#include <string.h>

struct Str {
  char buf[32];
  Str() { buf[0] = 0; }
  Str &operator=(const char *s) { strcpy(buf, s); return *this; }
};

int main() {
  Str tab;
  for (int i = 0; i < 3; i++) tab =+ "    ";
  int arr[3] = { 4, 5, 6 };
  int *p = +arr;
  const char *q = +"xyz" + 1;
  printf("[%s] %u %d %s %d\\n", tab.buf, (unsigned)strlen(tab.buf), p[2], q, +*p);
  return 0;
}
`);

// A const member operator on a non-const object against an operator template taking its operand by value: a tie
// on ranks, so the member wins (Irrlicht's quaternion * vector3df beside its scalar * vector3d<T>).
C11('cxx-member-operator-over-template', `
#include <stdio.h>

template <class T> struct V3 {
  T x, y, z;
  V3(T a, T b, T c) : x(a), y(b), z(c) {}
  V3<T> operator*(const T v) const { return V3<T>(x * v, y * v, z * v); }
};
// Irrlicht's scalar * vector, whose body only a number can instantiate.
template <class S, class T> V3<T> operator*(const S scalar, const V3<T> &vector) { return vector * scalar; }

struct Quat {
  float w;
  Quat(float a) : w(a) {}
  V3<float> operator*(const V3<float> &v) const { return V3<float>(v.x + w, v.y + w, v.z + w); }
};

int main() {
  Quat q(10);
  V3<float> d(1, 2, 3);
  V3<float> a = q * d, b = 2 * d, c = Quat(100) * (d * 2.0f);
  printf("%g %g %g / %g %g %g / %g\\n", a.x, a.y, a.z, b.x, b.y, b.z, c.z);
  return 0;
}
`);

// Argument-dependent lookup through an enumeration's namespace (3.4.2/2), and a class's for the enumeration it
// declares: Irrlicht's getVertexPitchFromType(vType).
C11('cxx-adl-enum-namespace', `
#include <stdio.h>

namespace irr { namespace video {
  enum E_VERTEX_TYPE { EVT_STANDARD = 0, EVT_2TCOORDS, EVT_TANGENTS };
  inline unsigned getVertexPitchFromType(E_VERTEX_TYPE t) { return t == EVT_STANDARD ? 36 : t == EVT_2TCOORDS ? 44 : 60; }
  struct Mesh { enum Kind { K_SOLID = 3, K_WIRE }; };
  int weight(Mesh::Kind k) { return k * 10; }
} }

unsigned pitch(irr::video::E_VERTEX_TYPE v) { return 2 * getVertexPitchFromType(v); }

int main() {
  printf("%u %u %d\\n", pitch(irr::video::EVT_2TCOORDS), pitch(irr::video::EVT_TANGENTS), weight(irr::video::Mesh::K_WIRE));
  return 0;
}
`);

// A template parameter that points to a member function, and &C::f as its argument, virtual ones through the
// object's table (AngelScript's aswrappedcall.hpp, which SuperTuxKart's script engine includes).
C11('cxx-member-function-template-argument', `
#include <stdio.h>

// aswrappedcall.hpp's shape: a wrapper per callable type, whose nested template takes the callable itself.
template <typename T> struct Wrapper {};
template <typename R> struct Wrapper<R (*)(void)> {
  template <R (*fp)(void)> static R call() { return fp(); }
};
template <typename T> struct Wrapper<void (T::*)(void)> {
  template <void (T::*fp)(void)> static void call(T *o) { (o->*fp)(); }
};
template <typename T, typename R> struct Wrapper<R (T::*)(void)> {
  template <R (T::*fp)(void)> static R call(T *o) { return (o->*fp)(); }
};

int seven() { return 7; }
struct Counter { int n; Counter(int x) : n(x) {} void bump() { n += 10; } int get() { return n; } virtual int twice() { return 2 * n; } };
struct Loud : Counter { Loud() : Counter(5) {} int twice() { return 1000 + n; } };

int main() {
  Counter c(1);
  Loud l;
  Wrapper<void (Counter::*)(void)>::call<&Counter::bump>(&c);
  printf("%d %d %d %d\\n", Wrapper<int (*)(void)>::call<seven>(), Wrapper<int (Counter::*)(void)>::call<&Counter::get>(&c),
         Wrapper<int (Counter::*)(void)>::call<&Counter::twice>(&c), Wrapper<int (Counter::*)(void)>::call<&Counter::twice>(&l));
  return 0;
}
`);

// `new T{...}` list-initialises the object (5.3.4/17): an aggregate, a constructor, the initializer-list one first.
C11('cxx11-new-braces', `
#include <stdio.h>
namespace std {
  typedef unsigned int size_t;
  template<class E> class initializer_list {
    const E *_M_array; size_t _M_len;
    initializer_list(const E *a, size_t l) : _M_array(a), _M_len(l) { }
  public:
    initializer_list() : _M_array(0), _M_len(0) { }
    size_t size() const { return _M_len; }
    const E *begin() const { return _M_array; }
    const E *end() const { return _M_array + _M_len; }
  };
}

struct Info { int v, w; };
struct Pair { int a, b; Pair(int x, int y) : a(x), b(y * 2) {} };
struct Bag { int n, sum; Bag(int count, int value) : n(count), sum(-1) { (void)value; }
  Bag(std::initializer_list<int> l) : n((int)l.size()), sum(0) { for (const int *p = l.begin(); p != l.end(); ++p) sum += *p; } };

int main() {
  Info *i = new Info{7, 8};
  Info *z = new Info{};
  Pair *p = new Pair{3, 4};
  Bag *b = new Bag{3, 4};
  int *k = new int{5};
  printf("%d %d / %d %d / %d %d / %d %d / %d\\n", i->v, i->w, z->v, z->w, p->a, p->b, b->n, b->sum, *k);
  delete i; delete z; delete p; delete b; delete k;
  return 0;
}
`);

// gcc's predefined float/double macros and its infinity and NaN builtins, which libstdc++'s <limits> returns.
C11('cxx11-gcc-float-macros', `
#include <stdio.h>

// What libstdc++'s <limits> reads: gcc's predefined float and double macros, and its infinity and NaN builtins.
constexpr float fmax_() { return __FLT_MAX__; }
int main() {
  float inf = __builtin_huge_valf(), finf = __builtin_inff();
  double dinf = __builtin_huge_val(), qn = __builtin_nan(""), sn = __builtin_nans("");
  float fqn = __builtin_nanf("");
  printf("%g %g %g %g %d %d %d %d %d\\n", fmax_(), __FLT_MIN__, __FLT_EPSILON__, __FLT_DENORM_MIN__, __FLT_DIG__,
         __FLT_MIN_EXP__, __FLT_MAX_10_EXP__, __FLT_RADIX__, __FLT_DECIMAL_DIG__);
  printf("%.17g %.17g %.17g %g %d %d %d\\n", __DBL_MAX__, __DBL_MIN__, __DBL_EPSILON__, __DBL_DENORM_MIN__, __DBL_DIG__,
         __DBL_MAX_EXP__, __DBL_MIN_10_EXP__);
  printf("%g %g %g %d %d %d %d\\n", inf, finf, dinf, qn != qn, sn != sn, fqn != fqn, __FLT_HAS_INFINITY__ + __DBL_HAS_QUIET_NAN__ + __FLT_HAS_DENORM__);
  return 0;
}
`);

// nullptr's type is std::nullptr_t, not void *: it converts to any pointer even as a variable, picks its own
// overload, and T * deduces nothing from it (make_tuple(0u, 0u, nullptr) into a tuple<..., Material *> in STK).
C11('cxx11-nullptr-t', `
#include <stdio.h>

typedef decltype(nullptr) nullptr_t;
struct Material { int id; };

template <class A, class B> struct Pair {
  A a; B b;
  Pair(A x, B y) : a(x), b(y) {}
  // tuple's converting constructor: each element converted as it is.
  template <class C, class D> Pair(const Pair<C, D> &o) : a(o.a), b(o.b) {}
};
template <class A, class B> Pair<A, B> make(A a, B b) { return Pair<A, B>(a, b); }

template <class T> const char *kind(T) { return "value"; }
template <class T> const char *kind(T *) { return "pointer"; }
const char *which(int) { return "int"; }
const char *which(void *) { return "void *"; }
const char *which(nullptr_t) { return "nullptr_t"; }
const char *arg(Material *) { return "Material *"; }

int main() {
  Pair<unsigned, Material *> p = make(3u, nullptr);
  nullptr_t n = nullptr;
  Material *m = n;
  void (*fp)(int) = n;
  bool same = make(1, nullptr).b == nullptr;
  printf("%u %d %d %d %d\\n", p.a, p.b == 0, m == 0, fp == 0, (int)same);
  printf("%s %s %s %s %s %d\\n", which(nullptr), which((void *)0), which(0), kind(nullptr), arg(n), (int)sizeof(nullptr_t));
  return 0;
}
`);

// Partial ordering compares only the parameters the call has arguments for (14.8.2.4/3), a trailing pack made up
// empty: tuple's converting _Tuple_impl constructor over its forwarding one.
C11('cxx11-partial-order-call-arguments', `
#include <stdio.h>

template <bool B, class T = void> struct enable_if {};
template <class T> struct enable_if<true, T> { typedef T type; };
template <class T> struct remove_reference { typedef T type; };
template <class T> struct remove_reference<T &> { typedef T type; };
template <class T> T &&forward(typename remove_reference<T>::type &t) { return static_cast<T &&>(t); }

// tuple's _Tuple_impl: a forwarding constructor beside a converting one; for one argument, the second is more
// specialised on the one parameter the call has an argument for.
template <int I, class... E> struct Impl;
template <int I, class H> struct Impl<I, H> {
  H head; int how;
  Impl(const H &h) : head(h), how(0) {}
  template <class U, class... Us, class = typename enable_if<sizeof...(Us) == 0>::type>
  explicit Impl(U &&u, Us &&...) : head(forward<U>(u)), how(1) {}
  template <class U> Impl(Impl<I, U> &&o) : head(o.head), how(2) {}
};

// A free pair of the same shape: f(U &&, Us &&...) against f(Impl<0, U> &&).
template <class U, class... Us> int f(U &&, Us &&...) { return 10 + (int)sizeof...(Us); }
template <class U> int f(Impl<0, U> &&) { return 20; }

int main() {
  Impl<0, long> a(Impl<0, int>(7));
  Impl<0, long> b(5);
  printf("%ld %d / %ld %d / %d %d %d\\n", a.head, a.how, b.head, b.how, f(Impl<0, int>(1)), f(1), f(1, 2));
  return 0;
}
`);

// sizeof and __alignof__ of a class with bit-fields as constants (a template argument), laid out by gcc's rule:
// Irrlicht's SMaterial in <ext/aligned_buffer.h>'s aligned_storage<sizeof(_Tp), ...>.
C11('cxx-bitfield-class-size-constant', `
#include <stdio.h>

template <unsigned N, unsigned A> struct Storage { char data[N]; unsigned align() const { return A; } };

// Irrlicht's SMaterial in small: bool and unsigned bit-fields beside plain members.
struct Mat { unsigned char type; bool wire : 1; bool fog : 1; unsigned layers : 5; unsigned zbuf : 3; float shine; };
struct Bits { char a : 3; char b : 6; };
struct Wide { int x; unsigned long long big : 40; short s : 9; };
struct Mixed { Mat m; Bits b; char tail; };
union U { int i : 7; unsigned short h; };
template <class T> struct Buf : Storage<sizeof(T), __alignof__(T)> { };

int main() {
  Buf<Mat> a; Buf<Bits> b; Buf<Wide> c; Buf<Mixed> d; Buf<U> e;
  printf("%u %u %u %u %u\\n", (unsigned)sizeof(a.data), (unsigned)sizeof(b.data), (unsigned)sizeof(c.data), (unsigned)sizeof(d.data), (unsigned)sizeof(e.data));
  printf("%u %u %u %u %u\\n", a.align(), b.align(), c.align(), d.align(), e.align());
  printf("%u %u %u %u %u\\n", (unsigned)sizeof(Mat), (unsigned)sizeof(Bits), (unsigned)sizeof(Wide), (unsigned)sizeof(Mixed), (unsigned)sizeof(U));
  return 0;
}
`);

// A local (and a static) array of arrays of objects from its rows' braces, short rows default-constructed, every
// element destroyed (STK's bounding_box_3d.hpp, `Vec3 box_faces[6][4] = { { ... }, ... }`).
C11('cxx-array-of-arrays-of-objects-braces', `
#include <stdio.h>

static int live = 0, made = 0;
struct V { float x, y; V() : x(-1), y(-1) { ++live; ++made; } V(float a, float b) : x(a), y(b) { ++live; ++made; }
  V(const V &o) : x(o.x), y(o.y) { ++live; ++made; } ~V() { --live; } V operator+(const V &o) const { return V(x + o.x, y + o.y); } };

float sum(int k) {
  V c[3] = { V(1, 2), V(3, 4), V(5, 6) };
  // STK's bounding_box_3d.hpp: rows of copies, the last row short and the last row missing.
  V faces[3][3] = { { c[0], c[1], c[2] }, { c[2] + c[0], c[1] }, };
  static V once[2][2] = { { V(7, 8), V(9, 10) }, { V(11, 12) } };
  float s = 0;
  for (int i = 0; i < 3; i++) for (int j = 0; j < 3; j++) s += faces[i][j].x * (i + 1) + faces[i][j].y;
  return s + once[k][k].x + once[1][1].y;
}

int main() {
  float a = sum(0), b = sum(1);
  printf("%g %g live %d made %d\\n", a, b, live, made);
  return 0;
}
`);

// pair's constructors, each behind an unnamed defaulted template parameter: partial ordering ignores it, and a
// folded const int is an lvalue to a forwarding reference -- (const T1 &, U2 &&) wins, as under g++.
C11('cxx11-pair-constructor-order', `
#include <stdio.h>

template <bool B, class T = void> struct enable_if {};
template <class T> struct enable_if<true, T> { typedef T type; };

// libstdc++ 4.9's pair: each perfect-forwarding constructor guarded by an unnamed defaulted template parameter.
// With an lvalue T1, (const T1 &, U2 &&) is more specialised than (U1 &&, U2 &&).
template <class T1, class T2> struct Pair {
  T1 first; T2 second; int how;
  template <class U2, class = typename enable_if<true>::type> Pair(const T1 &x, U2 &&y) : first(x), second(y), how(1) {}
  template <class U1, class U2, class = typename enable_if<true>::type> Pair(U1 &&x, U2 &&y) : first(x), second(y), how(2) {}
};

int main() {
  int kk = 4;
  const int &k = kk;  // a const lvalue: both constructors bind it exactly
  const int n = 6;    // ...and so is a const int with a constant initialiser
  float f = 2.5f;
  unsigned short u = 9;
  Pair<int, float> a(k, f);
  Pair<int, int> b(k, u);
  Pair<long, int> c(k, u);
  Pair<int, int> d(n, u);
  printf("%d %g %d / %d %d %d / %ld %d / %d %d\\n", a.first, a.second, a.how, b.first, b.second, b.how, c.first, c.how, d.first, d.how);
  return 0;
}
`);

// A namespace-scope using-declaration of functions joins the overloads already there, in a set of its own
// (7.3.3/13): <cmath>'s std::abs(float) beside <cstdlib>'s `using ::abs;`, and ::abs gains nothing.
C11('cxx-using-declaration-merges-overloads', `
#include <stdio.h>

// <cstdlib> and <cmath> in both orders: a using-declaration joins the overloads a namespace already has, and
// what the namespace declares afterwards does not reach the global function.
int mag(int x) { return x < 0 ? -x : x; }
namespace A {
  inline double mag(double x) { return x < 0 ? -x : x; }
  using ::mag;
  inline long mag(long x) { return x < 0 ? -x : x; }
}
namespace B {
  using ::mag;
  inline float mag(float x) { return x < 0 ? -x : x; }
}
const char *kind(int) { return "int"; }
const char *kind(long) { return "long"; }
const char *kind(float) { return "float"; }
const char *kind(double) { return "double"; }

int main() {
  printf("%s %s %s / %s %s / %s\\n", kind(A::mag(-2.5)), kind(A::mag(-3)), kind(A::mag(-4L)), kind(B::mag(-1.5f)), kind(B::mag(-5)),
         kind(mag(-6)));
  printf("%g %d %ld %g %d\\n", A::mag(-2.5), A::mag(-3), A::mag(-4L), B::mag(-1.5f), B::mag(-5));
  return 0;
}
`);

// Partial ordering with a template parameter pack, made up as an empty pack: <tuple>'s swap over <bits/move.h>'s.
C11('cxx11-partial-order-pack', `
#include <stdio.h>

// <bits/move.h>'s swap(_Tp &, _Tp &) against <tuple>'s swap(tuple<_Elements...> &, tuple<_Elements...> &): the
// second is more specialised, its pack made up as an empty one when the two are ordered.
template <class... E> struct Tup { int tag; };
template <class T> const char *sw(T &, T &) { return "generic"; }
template <class... E> const char *sw(Tup<E...> &, Tup<E...> &) { return "tuple"; }
template <class T, class... E> const char *first(T, E...) { return "T, E..."; }
template <class T> const char *first(T *) { return "T *"; }

int main() {
  Tup<int, char> a, b;
  Tup<> e, f;
  int x = 1, y = 2;
  printf("%s %s %s / %s %s\\n", sw(a, b), sw(e, f), sw(x, y), first(&x), first(x, 'c'));
  return 0;
}
`);

// A parameter, or a data member declared below the member functions, hides a TEMPLATE of its name (Irrlicht's
// string::allocator beside std::allocator, STK's `rect` beside core::rect).
C11('cxx-name-hides-template', `
#include <stdio.h>

// A member or a local hides a type a using-directive brings in (3.4.1/2: its names are as if declared in the
// nearest namespace enclosing both): Irrlicht's string<T, TAlloc>::allocator against std::allocator, STK's
// \`core::recti sized_rect = rect;\` inside \`using namespace core\`.
namespace lib {
  template <class T> struct allocator { int dummy; };
  template <class T> struct rect { T x; };
  struct Widget { int id; };
}
using namespace lib;

struct Alloc { int freed; void deallocate(int n) { freed += n; } };
struct Str {
  Str() : array(3) { allocator.freed = 0; }
  int drop() { allocator.deallocate(array); return allocator.freed; }
  // declared after the member functions that use it, as irrString.h's are
  Alloc allocator;
  int array;
};

int use(int rect) { int Widget = rect * 2; return Widget + rect; }

int main() {
  Str s;
  printf("%d %d\\n", s.drop(), use(5));
  return 0;
}
`);

// A block's using-directive: its names as if declared in the enclosing namespace, so a member function's class
// comes first (7.3.4/2) -- to the parser and to name lookup (STK's options_screen_video.cpp).
C11('cxx-block-using-directive-after-class', `
#include <stdio.h>

namespace GE {
  struct Widget { int id; };
  struct Ribbon : Widget { int rows; };
  // a plain function, as GUIEngine::getWidget is: to the parser, \`getWidget<\` would be a comparison
  Widget *getWidget(const char *);
}
GE::Widget *GE::getWidget(const char *) { static Ribbon r; r.rows = 1; return &r; }

struct Screen {
  template <class T> T *getWidget(const char *) { static T t; t.rows = 2; return &t; }
};

struct Video : Screen {
  int apply(int which);
};
// defined out of its class, as OptionsScreenVideo::eventCallback is
int Video::apply(int which) {
    if (which) {
      // STK's options_screen_video.cpp: a block's using-directive, then Screen::getWidget<T> (the member wins).
      using namespace GE;
      Ribbon *w1 = getWidget<Ribbon>("resolutions");
      return w1->rows;
    }
    return 0;
}

namespace outer {
  int rows = 7;
  int count() {
    // a block's directive in a namespace's function: GE's names are found, past the block and its enclosing one
    { using namespace GE; { Ribbon r; r.rows = rows; Widget *w = &r; return w == &r ? r.rows + 1 : 0; } }
  }
}

int main() {
  Video v;
  printf("%d %d\\n", v.apply(1), outer::count());
  return 0;
}
`);

// An aggregate whose members have constructors, from nested braces: each member list-initialised by its
// constructor, in place (no copy), locally, at file scope and static (STK's b3d_mesh_loader.cpp).
C11('cxx11-aggregate-member-braces', `
#include <stdio.h>

static int copies = 0;
struct V3 { float X, Y, Z; V3() : X(0), Y(0), Z(0) {} V3(float x, float y, float z) : X(x), Y(y), Z(z) {}
  V3(const V3 &o) : X(o.X), Y(o.Y), Z(o.Z) { ++copies; } };
struct Q { float a, b, c, d; Q(float x, float y, float z, float w) : a(x), b(y), c(z), d(w) {} Q() : a(0), b(0), c(0), d(1) {} };

// An aggregate of classes with constructors, assigned from nested braces: each member from its own braces
// (STK's b3d_mesh_loader.cpp, \`r.second[index] = { { position }, { rotation }, { scale } };\`).
struct LocRotScale { V3 m_loc; Q m_rot; V3 m_scale; };

LocRotScale global = { { 1, 1, 2 }, { 0, 0, 0, 3 }, { } };
float local() { static LocRotScale once = { { 5, 8, 13 } }; return once.m_loc.Z + once.m_rot.d; }

int main() {
  LocRotScale all[2];
  V3 position(1, 2, 3), scale(4, 5, 6);
  Q rotation(0.5f, 0, 0, 0.5f);
  all[1] = { { position }, { rotation }, { scale } };
  LocRotScale one = { { 7, 8, 9 }, { }, { position } };
  printf("%g %g %g %g | %g %g %g %g | copies %d\\n", all[1].m_loc.Y, all[1].m_rot.a, all[1].m_scale.Z, all[0].m_rot.d,
         one.m_loc.X, one.m_rot.d, one.m_scale.Z, one.m_loc.Z, copies);
  printf("%g %g %g %g\\n", global.m_loc.Z, global.m_rot.d, global.m_scale.X, local());
  return 0;
}
`);

// A member the braces leave out is value-initialised: one with a default constructor runs it (8.5.1/7).
C('cxx-aggregate-omitted-member-constructed', `
#include <stdio.h>

struct Q { float a, d; Q(float x, float w) : a(x), d(w) {} Q() : a(0), d(1) {} };
struct P2 { int x; Q q; };
// the members between: a scalar, an array and a pointer, zero
struct P3 { int x; int y; float f[2]; const char *s; Q q; int z; };

P2 g = { 4 };
int main() {
  P2 l = { 3 };
  static P2 s = { 5 };
  P3 m = { 9 };
  static P3 n = { 8 };
  printf("%g %g %g / %d %d %g %d %g %d / %g %d\\n", l.q.d, g.q.d, s.q.d, m.x, m.y, m.f[1], m.s == 0, m.q.d, m.z, n.q.d, n.y);
  return 0;
}
`);

// A reference to non-const bound through a conversion function returning an lvalue reference (13.3.1.6).
C('cxx-reference-through-conversion-function', `
#include <stdio.h>

// A non-const reference bound through a conversion function that returns an lvalue reference (13.3.1.6):
// STK's \`std::map<std::string, uint32_t>& addr = UserConfigParams::m_address_history;\`.
template <class K, class V> struct Map { K k; V v; };
template <class T, class U> struct Param {
  Map<T, U> m_elements;
  operator Map<T, U> &() { return m_elements; }
};
struct Base { int b; };
struct Derived : Base { int d; };
struct Holder { Derived x; operator Derived &() { return x; } };

Param<int, unsigned> history;
int bump(Map<int, unsigned> &m) { return ++m.v; }

int main() {
  Map<int, unsigned> &addr = history;
  addr.v = 41;
  Holder h;
  Base &b = h;  // a reference to a base of what it returns
  b.b = 5;
  int after = bump(history);
  printf("%u %d %d\\n", history.m_elements.v, after, h.x.b);
  return 0;
}
`);

// A list of one list: the copy and move constructors take no user-defined conversion of the one item
// (13.3.3.1/4), and braces an aggregate cannot take convert to nothing (std::map from `{{ {k, v}, ... }}`).
C11('cxx11-list-of-one-list', `
#include <stdio.h>

// libstdc++ 4.9's <initializer_list>, whose layout the compiler fills
namespace std {
  template <class E> class initializer_list {
    const E *_M_array; unsigned _M_len;
    constexpr initializer_list(const E *a, unsigned l) : _M_array(a), _M_len(l) {}
  public:
    constexpr initializer_list() : _M_array(0), _M_len(0) {}
    constexpr unsigned size() const { return _M_len; }
    constexpr const E *begin() const { return _M_array; }
    constexpr const E *end() const { return _M_array + _M_len; }
  };
}

// \`std::map<unsigned, stringw> readable = {{ { A, "A" }, ... }};\` (STK's gamepad_config.cpp): the outer list has one
// element, and for the copy and move constructors no user-defined conversion of it is considered (13.3.3.1/4) --
// so it is the initializer_list constructor's list.
struct Pair { unsigned k; const char *v; };
struct Map {
  int n, how;
  Map(std::initializer_list<Pair> l) : n((int)l.size()), how(1) {}
  Map(const Map &o) : n(o.n), how(2) {}
  Map(Map &&o) : n(o.n), how(3) {}
};
struct Vec {
  int n, how;
  Vec(std::initializer_list<int> l) : n((int)l.size()), how(1) {}
  Vec(const Vec &o) : n(o.n), how(2) {}
};

int main() {
  Map readable = {{ { 1, "A" }, { 2, "B" }, { 3, "X" } }};
  Map direct{{ { 1, "A" } }};
  Vec v = {{ 4 }};  // the int list of one: 4
  printf("%d %d / %d %d / %d %d\\n", readable.n, readable.how, direct.n, direct.how, v.n, v.how);
  return 0;
}
`);

// A partial specialisation giving one parameter twice is the more specialised (<tuple>'s __tuple_compare).
C('cxx-partial-specialisation-repeated-parameter', `
#include <stdio.h>

// A partial specialisation that gives a parameter twice is the more specialised (14.5.5.2): <tuple>'s
// __tuple_compare<0, __i, __i, _Tp, _Up> (the end of the comparison) over __tuple_compare<0, __i, __j, _Tp, _Up>.
template <unsigned E, unsigned I, unsigned J, class T, class U> struct Cmp;
template <unsigned I, unsigned J, class T, class U> struct Cmp<0, I, J, T, U> { static int step() { return 1 + Cmp<0, I + 1, J, T, U>::step(); } };
template <unsigned I, class T, class U> struct Cmp<0, I, I, T, U> { static int step() { return 100; } };
template <class A, class B> struct Same { static const int v = 0; };
template <class A> struct Same<A, A> { static const int v = 1; };

int main() {
  printf("%d %d %d %d\\n", Cmp<0, 0, 2, int, char>::step(), Cmp<0, 3, 3, int, int>::step(), Same<int, int>::v, Same<int, long>::v);
  return 0;
}
`);

// An xvalue passed by value is moved into the parameter, not copied (a unique_ptr through __push_heap).
C11('cxx11-xvalue-argument-moved', `
#include <stdio.h>

// An xvalue given to a parameter by value is moved into it (libstdc++'s __push_heap(..., _Tp __value, ...) called
// with _GLIBCXX_MOVE(*(__last - 1)), _Tp a unique_ptr whose copy constructor is deleted).
static int alive = 0, moves = 0;
struct Uniq {
  int *p;
  explicit Uniq(int *q) : p(q) { ++alive; }
  Uniq(const Uniq &) = delete;
  Uniq(Uniq &&o) : p(o.p) { o.p = 0; ++alive; ++moves; }
  ~Uniq() { delete p; --alive; }
};
template <class T> T &&mv(T &x) { return static_cast<T &&>(x); }

int take(Uniq u) { return u.p ? *u.p : -1; }
template <class T> int sink(T v) { return take(mv(v)); }

int main() {
  Uniq a(new int(7)), b(new int(9));
  int r1 = take(mv(a));
  int r2 = sink(static_cast<Uniq &&>(b));
  printf("%d %d / %d %d / alive %d moves %d\\n", r1, r2, a.p == 0, b.p == 0, alive, moves);
  return 0;
}
`);

// A defaulted move constructor: chosen for an rvalue, it moves each member that can be moved and copies a const one.
C11('cxx11-defaulted-move-constructor', `
#include <stdio.h>

// A defaulted move constructor moves each member (12.8/15): libstdc++'s \`constexpr pair(pair&&) = default;\` for a
// pair<const std::string, std::unique_ptr<...>>, inserted into a map (STK's kart_properties_manager.cpp).
static int alive = 0, moves = 0, copies = 0;
struct Uniq {
  int *p;
  explicit Uniq(int *q) : p(q) { ++alive; }
  Uniq(const Uniq &) = delete;
  Uniq(Uniq &&o) : p(o.p) { o.p = 0; ++alive; ++moves; }
  ~Uniq() { delete p; --alive; }
};
struct Name { int n; Name(int k) : n(k) {} Name(const Name &o) : n(o.n) { ++copies; } };
template <class A, class B> struct Pair {
  A first; B second;
  Pair(const A &a, B &&b) : first(a), second(static_cast<B &&>(b)) {}
  Pair(const Pair &) = default;
  Pair(Pair &&) = default;
};
template <class T> T &&mv(T &x) { return static_cast<T &&>(x); }

int main() {
  Pair<const Name, Uniq> p(Name(3), Uniq(new int(5)));
  Pair<const Name, Uniq> q(mv(p));
  Pair<const Name, Uniq> *h = new Pair<const Name, Uniq>(static_cast<Pair<const Name, Uniq> &&>(q));
  printf("%d %d %d / %d %d / alive %d moves %d copies %d\\n", h->first.n, *h->second.p, q.first.n, p.second.p == 0,
         q.second.p == 0, alive, moves, copies);
  delete h;
  printf("alive %d\\n", alive);
  return 0;
}
`);

// An alias-declaration in a block: a typedef of the block (it crashed the compiler: no qualified name to look up).
C11('cxx11-block-alias-declaration', `
#include <stdio.h>

template <class A, class B> struct Pair { A first; B second; };
typedef int Unit;

int main() {
  int total = 0;
  {
    // An alias-declaration in a block (SuperTuxKart's sp_base.cpp, \`using DrawCallPair = std::pair<...>;\`),
    // hiding one outside it for the block only.
    using Unit = double;
    using DrawCallPair = Pair<const char *, Unit>;
    DrawCallPair p = { "x", 2.5 };
    total += (int)(p.second * 2) + (int)sizeof(Unit);
  }
  Unit after = 3;
  printf("%d %d\\n", total, (int)sizeof(after) + after);
  return 0;
}
`);

// An array's bound binds a template parameter (is_array<T[N]>, so std::decay), and a function template's explicit
// specialisations are its instances for their arguments -- given, or deduced -- each a function of its own.
C('cxx-array-bound-and-function-explicit-specialisation', `
#include <stdio.h>

template <class T> struct Decay { typedef T type; };
template <class T, unsigned N> struct Decay<T[N]> { typedef T *type; };
template <class T> struct Decay<T &> { typedef typename Decay<T>::type type; };
template <class T> struct IsArray { static const int value = 0; };
template <class T, unsigned N> struct IsArray<T[N]> { static const int value = 1; };
template <class T> struct IsArray<T[]> { static const int value = 2; };

template <class T> const char *name() { return "other"; }
template <> const char *name<const char *>() { return "const char *"; }
template <> const char *name<char *>() { return "char *"; }

struct Foo { int v; };
template <class T> int swapv(T &a, T &b) { T t = a; a = b; b = t; return 1; }
template <> int swapv<Foo>(Foo &a, Foo &b);  // declared, then defined below
template <class T> int kind(T) { return 0; }
template <> int kind(double) { return 2; }  // its argument deduced: an overload, as before

int main() {
  printf("%d %d %d %d\\n", IsArray<const char[4]>::value, IsArray<int[]>::value, IsArray<int>::value, IsArray<int *>::value);
  printf("%s %s %s %s\\n", name<Decay<const char (&)[4]>::type>(), name<Decay<char[9]>::type>(), name<const char *>(), name<int>());
  Foo a = { 1 }, b = { 2 };
  int x = 3, y = 4;
  int s1 = swapv(a, b), s2 = swapv<Foo>(a, b), s3 = swapv(x, y);
  printf("%d %d %d %d / %d %d %d\\n", s1, s2, s3, a.v * 10 + b.v, kind(1.0), kind(1), kind<double>(2.0));
  return 0;
}
template <> int swapv<Foo>(Foo &a, Foo &b) { int t = a.v; a.v = b.v + 100; b.v = t; return 7; }
`);

// An array new list-initialised, and a placement new whose type-id is parenthesised.
C11('cxx11-array-new-braces-and-parenthesised-placement', `
#include <stdio.h>
#include <stddef.h>

inline void *operator new(size_t, void *p) { return p; }

struct Vec { float x, y, z; Vec(float a, float b, float c) : x(a), y(b), z(c) {} };

int main() {
  // STK's script_track.cpp: an array new with its elements in braces.
  double *d = new double[3] { 1.5, 2.5 };
  int *n = new int[2] {};
  // STK's scriptvec3.cpp: placement new of a parenthesised type-id.
  double memory[2];
  Vec *v = new (memory)(Vec)(Vec(4, 5, 6));
  printf("%g %g %g %d %d / %g %g\\n", d[0], d[1], d[2], n[0], n[1], v->y, v->z);
  delete[] d;
  delete[] n;
  return 0;
}
`);

// An operator of an enumeration is found in the enumeration's namespace (argument-dependent lookup).
C('cxx-enum-operator-found-by-its-namespace', `
#include <stdio.h>

// <bits/ios_base.h>: openmode's bits are static consts of an enum that has its own operator|.
namespace N {
enum Mode { M_in = 1 << 3, M_bin = 1 << 2, M_end = 1 << 16 };
inline Mode operator|(Mode a, Mode b) { return Mode(static_cast<int>(a) | static_cast<int>(b)); }
struct Base {
  typedef Mode openmode;
  static const openmode in = M_in;
  static const openmode binary = M_bin;
};
}

int take(N::Mode m) { return (int)m; }
int take(int) { return -1; }

int main() {
  N::Base::openmode m = N::Base::in | N::Base::binary;
  printf("%d %d %d\\n", (int)m, take(N::Base::in | N::Base::binary), take(N::M_in | N::M_bin));
  return 0;
}
`);

// The out-of-line member of a partial specialisation over a value parameter: the specialisation's, not the primary's.
C('cxx-partial-specialisation-value-parameter-member', `
#include <stdio.h>

// A partial specialisation over a value parameter whose member is defined out of line, the value used as a
// template argument (as <tuple>'s _Tuple_impl<_Idx, ...> members are).
template <class T, int N> struct A { int f() const; };
template <int N> struct A<char, N> { int f() const; };
template <class T, int N> int A<T, N>::f() const { return N; }
template <int N> int A<char, N>::f() const { return N * 100; }

template <bool B, int N> struct Sel { int g() const; };
template <int N> struct Sel<true, N> { int g() const; };
template <bool B, int N> int Sel<B, N>::g() const { return -N; }
template <int N> int Sel<true, N>::g() const { return N + 1000; }

int main() {
  A<int, 3> a; A<char, 4> b; Sel<false, 5> c; Sel<true, 6> d;
  printf("%d %d %d %d\\n", a.f(), b.f(), c.g(), d.g());
  return 0;
}
`);

// GNU designated initialisers in C++: the members named in order, none skipped (what g++ 4.9 accepts).
C('cxx-gnu-designated-initialisers', `
#include <stdio.h>
#include <string.h>

// GNU C++ designated initialisers, naming the members in order from the first (SuperTuxKart's rich_presence.cpp).
struct Addr { unsigned short family; char path[6]; int port; };
struct Pair { Addr a; double w; };

int main() {
  struct Addr x = { .family = 7 };
  struct Pt { int u, v; double w; } y = { .u = 1, .v = 80, .w = 0.25 };
  Pt z = { .u = 2 };
  Pair p = { .a = { .family = 9 }, .w = 1.5 };
  printf("%d %d %d / %d %d %g / %d %d / %d %d %g\\n", x.family, x.path[0], x.port, y.u, y.v, y.w,
         z.u, z.v, p.a.family, p.a.port, p.w);
  return 0;
}
`);

// gcc's abs builtins, which libstdc++'s <cstdlib> calls for std::abs(long long).
C11('cxx11-gcc-abs-builtins', `
#include <stdio.h>
int main() {
  long long a = -5000000001LL;
  printf("%lld %ld %d %lld\\n", __builtin_llabs(a), __builtin_labs(-3L), __builtin_abs(-2), __builtin_llabs(7LL));
  return 0;
}
`);

// Calls of constexpr functions folded where a constant is required (stl_vector.h's __move_storage).
C11('cxx11-constexpr-call-constant', `
#include <stdio.h>

template <bool B> struct bool_c { static const bool value = B; };
struct Traits {
  static constexpr bool propagate() { return false; }
  static constexpr bool equal() { return true; }
};
template <typename A> struct Traits2 {
  static constexpr bool propagate() { return A::value; }
  static constexpr bool equal() { return !A::value; }
};

template <typename Tr> int pick() {
  // A local constexpr from constexpr calls, then a template argument (stl_vector.h's __move_storage).
  constexpr bool move_storage = Tr::propagate() || Tr::equal();
  return bool_c<move_storage>::value ? 1 : 0;
}

int main() {
  constexpr bool m = Traits::propagate() || Traits::equal();
  printf("%d %d %d %d\\n", (int)bool_c<m>::value, pick<Traits>(), pick<Traits2<bool_c<true> > >(), pick<Traits2<bool_c<false> > >());
  return 0;
}
`);

// <sys/time.h> twice (SuperTuxKart: <curl/curl.h>, then its own time.hpp): one struct timezone, one gettimeofday.
C11('cxx11-sys-time-twice', `
#include <sys/time.h>
#include <stdio.h>
#include <sys/time.h>
int main() {
  struct timeval a, b;
  int r = gettimeofday(&a, NULL);
  b = a; b.tv_usec += 1;
  struct timezone z = { 0, 0 };
  printf("%d %d %d\\n", r, timercmp(&a, &b, <) ? 1 : 0, z.tz_dsttime);
  return 0;
}
`);

// What std::bind needs of templates: member pointers in partial specialisations, nested pack expansions,
// a member class template's partial specialisation.
C11('cxx11-bind-machinery', `
#include <stdio.h>

template <typename T> T &&declval();
template <typename... T> struct tuple {};

// 1. \`T C::*\` matches a pointer to a member function, beside the forms that spell its parameters.
template <typename T> struct Wrap { static const int k = 0; };
template <typename T, typename C> struct Wrap<T C::*> { static const int k = 1; typedef T type; };
template <typename T> struct is_fn { static const int k = 0; };
template <typename R, typename... A> struct is_fn<R(A...)> { static const int k = 1; };
template <typename R, typename... A> struct is_fn<R(A...) const> { static const int k = 2; };

// 2. A volatile-qualified member function pattern does not tie with the unqualified one (<functional>'s _Mem_fn).
template <typename T> struct MemFn;
template <typename R, typename C, typename... A> struct MemFn<R (C::*)(A...)> { static const int k = 10; };
template <typename R, typename C, typename... A> struct MemFn<R (C::*)(A...) const> { static const int k = 20; };
template <typename R, typename C, typename... A> struct MemFn<R (C::*)(A...) volatile> { static const int k = 30; };
template <typename R, typename C> struct MemFn<R C::*> { static const int k = 40; };

// 3. The outer \`...\` expands Bound only: Args is expanded inside tuple<Args...> (14.5.3/5).
template <typename... T> int take(T...);
template <typename B> struct Mu { template <typename T> int operator()(B, T &) const { return 1; } };
template <typename... Bound> struct Binder {
  template <typename... Args, typename R = decltype(take(Mu<Bound>()(declval<Bound &>(), declval<tuple<Args...> &>())...))>
  static int count(Args...) { return sizeof...(Args) * 10 + sizeof...(Bound); }
};
static int sum() { return 0; }
template <typename T, typename... U> int sum(T v, U... rest) { return v + sum(rest...); }
template <typename... Bound> struct Binder2 {
  template <typename... Args> static int run(Args... a) { return sum(Mu<Bound>()(Bound(), *new tuple<Args...>())...) + sizeof...(a); }
};

// 4. A partial specialisation of a member class template.
template <typename A> struct Outer {
  template <typename S> struct result { static const int k = 0; };
  template <typename M, typename X> struct result<M(X, A)> { typedef X type; static const int k = 1; };
};

struct N { int v; void run() {} int get(int) const { return 1; } };

int main() {
  printf("%d %d %d %d\\n", Wrap<void (N::*)()>::k, is_fn<Wrap<void (N::*)()>::type>::k, is_fn<Wrap<int (N::*)(int) const>::type>::k, Wrap<int>::k);
  printf("%d %d\\n", MemFn<void (N::*)()>::k, MemFn<int (N::*)(int) const>::k);
  printf("%d %d\\n", Binder<int, char>::count(1, 2, 3), Binder2<int, long, char>::run(5, 6));
  Outer<long>::result<N(short, long)>::type s = 7;
  printf("%d %d %d\\n", Outer<long>::result<N(short, long)>::k, Outer<long>::result<N(short, int)>::k, (int)sizeof(s));
  return 0;
}
`);

// Default template arguments of a member template defined out of line (<functional>'s function(_Functor)).
C11('cxx11-member-template-default-from-declaration', `
#include <stdio.h>

template <bool B, typename T = void> struct enable_if {};
template <typename T> struct enable_if<true, T> { typedef T type; };
template <typename T> struct is_int { static const bool value = false; };
template <> struct is_int<int> { static const bool value = true; };

template <typename R> struct Box {
  R v;
  Box() : v(0) {}
  // The defaults are in the class only; the definitions below rename the parameters or leave them unnamed.
  template <typename F, typename = typename enable_if<!is_int<F>::value>::type> Box(F f);
  template <typename U, int N = sizeof(U)> int size(U) const;
  Box(int x) : v(x + 1000) {}
};

template <typename R>
template <typename G, typename>
Box<R>::Box(G g) : v(g()) {}

template <typename R>
template <typename W, int M>
int Box<R>::size(W) const { return M; }

static int seven() { return 7; }

int main() {
  Box<int> a(seven), b(5);
  printf("%d %d %d %d\\n", a.v, b.v, a.size('c'), a.size(1.0));
  return 0;
}
`);

// Move members beside defaulted copy ones (shared_ptr's): a T&& member is no copy member.
C11('cxx11-move-beside-defaulted-copy', `
#include <stdio.h>

template <typename T> struct Base {
  T *p; int n;
  Base() : p(0), n(0) {}
  Base(const Base &o) : p(o.p), n(o.n + 1) {}
  Base &operator=(const Base &o) { p = o.p; n = o.n + 10; return *this; }
};

// shared_ptr's shape: defaulted copy members beside user move members.
template <typename T> struct Ptr : Base<T> {
  Ptr() {}
  Ptr(const Ptr &) = default;
  Ptr &operator=(const Ptr &) = default;
  Ptr(Ptr &&o) : Base<T>(o) { this->n += 1000; }
  Ptr &operator=(Ptr &&o) { this->Base<T>::operator=(o); this->n += 2000; return *this; }
};

// Only move members: the copy ones are deleted in g++, so only rvalues are passed.
struct Mov {
  int v;
  Mov() : v(1) {}
  Mov(Mov &&o) : v(o.v + 100) {}
  Mov &operator=(Mov &&o) { v = o.v + 200; return *this; }
};

struct G { unsigned index; Ptr<int> s; };

static Ptr<int> make() { Ptr<int> r; r.n = 7; return r; }

int main() {
  G g; g.index = 1; g.s.n = 5;
  G h; h = g;                                    // implicit copy of G -> defaulted copy of Ptr
  G k(g);
  Ptr<int> a; const Ptr<int> b = g.s; a = b;     // copies from an lvalue
  Ptr<int> c; c = static_cast<Ptr<int> &&>(a);   // an xvalue: the move
  Ptr<int> d(static_cast<Ptr<int> &&>(c));
  Ptr<int> e; e = make();                        // a prvalue: the move
  Mov m; Mov m2(static_cast<Mov &&>(m)); m = Mov();
  printf("%u %d %u %d %d %d %d %d %d %d %d\\n", h.index, h.s.n, k.index, k.s.n, b.n, a.n, c.n, d.n, e.n, m2.v, m.v);
  return 0;
}
`);

// A restrict-qualified reference, a g++ extension that cxxabi.h's __do_upcast uses.
C11('cxx11-restrict-reference', `
#include <stdio.h>
struct R { int a, b; };
static void set(R & __restrict r, const int && __restrict__ v) { r.a = v; r.b = v * 2; }
int main() {
  R r;
  set(r, 21);
  printf("%d %d\\n", r.a, r.b);
  return 0;
}
`);

// Two overloads of fill chosen by enable_if on a trait (<bits/stl_algobase.h>'s __fill_n_a).
C11('cxx11-enable-if-overloads', `
#include <stdio.h>
namespace gx { template<bool, typename> struct en { }; template<typename T> struct en<true, T> { typedef T type; }; }
struct yes_ { }; struct no_ { };
template<typename T> struct is_ar { enum { v = 0 }; };
template<> struct is_ar<int> { enum { v = 1 }; };
template<typename T> struct is_sc { enum { v = is_ar<T>::v }; };
template<typename O, typename S, typename T>
inline typename gx::en<!is_sc<T>::v, O>::type fill(O f, S n, const T &x) { for (__decltype(n + 0) i = n; i > 0; --i, ++f) *f = x; return f; }
template<typename O, typename S, typename T>
inline typename gx::en<is_sc<T>::v, O>::type fill(O f, S n, const T &x) { const T t = x; for (__decltype(n + 0) i = n; i > 0; --i, ++f) *f = t + 1; return f; }
template<typename O, typename S, typename T> O fill_n(O f, S n, const T &x) { return fill(f, n, x); }
int main() { int a[3]; const int nine = 9; fill_n(a, 3u, nine); double b[2]; fill_n(b, 2u, 1.5); printf("%d %d %g\\n", a[0], a[2], b[1]); return 0; }
`);

// What libstdc++ 4.9's first headers write before any C++11 library code: a template parameter with no name
// (`template<bool> struct __truth_type`), g++'s attribute after a namespace's name, __typeof__ of an expression that
// starts like a type (`__typeof__(_Tp2() + _Up2())`, ext/type_traits.h), and noexcept specifications.
C11('cxx11-libstdcxx-preamble', `
#include <stdio.h>
namespace lib __attribute__ ((__visibility__ ("default"))) {
  struct yes { static const int v = 1; };
  struct no { static const int v = 0; };
  template<bool> struct truth { typedef no type; };
  template<> struct truth<true> { typedef yes type; };
  template<typename T, int = 8> struct size_of { static const int v = 8; };
  template<typename A, typename B> struct promote { typedef __typeof__(A() + B()) type; };
  inline int twice(int x) noexcept { return 2 * x; }
  inline int thrice(int x) noexcept(true) { return 3 * x; }
  inline int once(int x) throw() { return x; }
}
int main() {
  lib::promote<int, double>::type d = 7.5;
  lib::promote<char, char>::type i = 300;
  __typeof__(lib::twice(1)) t = 4;
  printf("%d %d %d %g %d %d %d %d %d\\n", lib::truth<true>::type::v, lib::truth<false>::type::v, lib::size_of<double>::v,
    d, i, (int)sizeof(t), lib::twice(3), lib::thrice(3), lib::once(3));
  return 0;
}
`);

// Arithmetic on a pointer steps by the pointee's size, so the pointee's struct must be defined even when no object of
// the class is ever made in the unit. SuperTuxKart's race_gui.cpp only calls std::vector<RemoteKartInfo>::size(): the
// C had `struct RemoteKartInfo;` alone, and `_M_finish - _M_start` divided by 1, not 44.
C('pointer-step-needs-definition', `
#include <stdio.h>
struct K { int a[11]; };
template <class T> struct V {
  T *b, *e;
  unsigned size() const { return e - b; }
  T *at(int i) const { return b + i; }
  T *last() const { T *p = e; --p; return p; }
  T *skip(int i) const { T *p = b; p += i; return p; }
  T *sub(int i) const { return &b[i]; }
};
struct M { V<K> v; };
static char buf[11 * 4 * 3];
int main() {
  M m; m.v.b = (K *)buf; m.v.e = (K *)(buf + sizeof buf);
  printf("%u %d %d %d %d\\n", m.v.size(), (int)((char *)m.v.at(2) - buf), (int)((char *)m.v.last() - buf),
    (int)((char *)m.v.skip(1) - buf), (int)((char *)m.v.sub(2) - buf));
  return 0;
}
`);

const active = cases.filter((c) => !FILTER || c.name.includes(FILTER));
console.log(version());
console.log(`gate-cxx: ${active.length} cases\n`);
const ref = referenceCases(active.map((c) => ({ files: { 'x.cpp': c.src }, cmd: `g++ -std=${c.std ?? 'gnu++98'} -w -o x x.cpp -lm 2>&1 && ./x` })));
let pass = 0;
const fails = [];
for (const [n, c] of active.entries()) {
  const g = ref[n];
  let got;
  try { got = compile(c.src, { file: `x${n}.cpp`, ...(c.std ? { cxx: { std: c.std } } : {}) }).run(); } catch (e) { fails.push({ c, why: `PRISM: ${e.message.split('\n')[0]}` }); continue; }
  const ours = got.stdout.replace(/\n$/, ''), theirs = g.out.replace(/\n$/, '');
  if (ours === theirs && got.code === g.rc) { pass++; if (VERBOSE) console.log(`  ok   ${c.name}`); continue; }
  fails.push({ c, why: `stdout differs (exit prism=${got.code} g++=${g.rc})\n    prism: ${JSON.stringify(ours)}\n    g++  : ${JSON.stringify(theirs)}` });
}
console.log(`${pass}/${active.length} C++ programs behave identically to a native i386 g++ build`);

/*
 * THE OPTION (compile.cxx, src/cxx/index.js): which units are C++, and in which dialect. No oracle
 * is needed for these -- each says what the option must make of one small program, and gcc's own
 * `-x c++` is the behaviour copied. A check that could not fail would be worth nothing, so each
 * pair is a build that must work beside the same build that must not.
 */
if (!FILTER) {
  const CLASS = '#include <stdio.h>\nclass A { int v; public: A(int x) : v(x) {} int twice() const { return v * 2; } };\nint main() { A a(21); printf("%d\\n", a.twice()); return 0; }\n';
  const PLAIN = '#include <stdio.h>\nint main(void) { int class = 42; printf("%d\\n", class); return 0; }\n';
  const STEP = (s) => `#include <stdio.h>\n${s}\nstatic int n(struct S *a, struct S *b) { return a - b; }\nstatic char buf[24];\nint main(void) { printf("%d\\n", n((struct S *)(buf + 24), (struct S *)buf)); return 0; }\n`;
  const out = (src, file, cxx) => { try { return compile(src, { file, cxx }).run().stdout.trim(); } catch (e) { return `refused: ${e.message.split('\n')[0]}`; } };
  const option = [
    ['a .c unit named C++ by the option runs as C++', out(CLASS, 'unit.c', { language: { '*': 'c++' } }) === '42'],
    ['...and is refused as C without it', out(CLASS, 'unit.c').startsWith('refused')],
    ['a .cpp unit named C by the option is read as C (`class` is an identifier)', out(PLAIN, 'unit.cpp', { language: { '*.cpp': 'c' } }) === '42'],
    ['...and is refused as C++ without it', out(PLAIN, 'unit.cpp').startsWith('refused')],
    ['cxx: false makes every unit C', out(PLAIN, 'unit.cpp', false) === '42'],
    ['an exact unit path wins over a pattern', out(CLASS, 'src/unit.c', { language: { 'unit.c': 'c++', '*.c': 'c', '*': 'c' } }) === '42'],
    ['std gnu++98 is accepted', out(CLASS, 'unit.cpp', { std: 'gnu++98' }) === '42'],
    ['std c++17 is refused by name', /^refused: .*c\+\+17.*C\+\+98/.test(out(CLASS, 'unit.cpp', { std: 'c++17' }))],
    ['a language that is neither c nor c++ is refused', /^refused: .*'c' or 'c\+\+'/.test(out(CLASS, 'unit.cpp', { language: { '*': 'objc' } }))],
    ['a key the option does not have is refused', /^refused: .*no 'standard'/.test(out(CLASS, 'unit.cpp', { standard: 'c++98' }))],
    // gcc's .C is C++; a DOS tree's AM_MAP.C is C (cxxForTarget): it took every unit of Heretic and Hexen.
    ['a .C unit is C++, as gcc decides, on a case-sensitive tree', out(CLASS, 'UNIT.C', cxxForTarget(undefined, false)) === '42'],
    ['...and C on a case-insensitive (DOS) tree: `class` is an identifier', out(PLAIN, 'UNIT.C', cxxForTarget(undefined, true)) === '42'],
    ['...where the target\'s own table still wins', out(CLASS, 'UNIT.C', cxxForTarget({ language: { 'UNIT.C': 'c++' } }, true)) === '42'],
    ['a compiler PRISM does not know is refused by name', /^refused: .*'borland'.*gcc, msvc/.test(out(CLASS, 'unit.cpp', { compiler: 'borland' }))],
    // What the C++ front end must never hand on (pointer-step-needs-definition): C that steps a pointer to an
    // incomplete struct, which gcc refuses and PRISM once compiled with a step of 1.
    ['a pointer step over an incomplete struct is refused, as gcc does', /^refused: .*incomplete struct S/.test(out(STEP('struct S;'), 'unit.c'))],
    ['...and the same step over the defined struct runs', out(STEP('struct S { int x[3]; };'), 'unit.c') === '2'],
  ];
  /*
   * compiler: "msvc" -- what Visual C++ 7.1 accepts and g++ refuses, as .kkrieger's player leans on it
   * (src/cxx/index.js). No oracle runs MSVC here, so each value is worked out by hand, and each rule
   * is a program that must run with the option beside the same program refused without it.
   */
  const MSVC = { compiler: 'msvc' };
  const KEYWORDS = '#include <stdio.h>\nstatic __forceinline unsigned __int64 big(__int32 a) { return (unsigned __int64)a << 33; }\n'
    + 'int __stdcall f(int __w64 x) { return x; }\n__declspec(noreturn) void die(void);\n'
    + 'int main() { printf("%d %d\\n", (int)(big(3) >> 32), f(7)); return 0; }\n';
  // /Zc:forScope-: i is 12 after both loops, s = 0+1+2+10+11.
  const FORSCOPE = '#include <stdio.h>\nint main() { int s = 0; for (int i = 0; i < 3; i++) s += i; for (int i = 10; i < 12; i++) s += i; printf("%d\\n", s * 100 + i); return 0; }\n';
  // C4239: the callee advances a temporary copy of q, so q still points at 'a'; with an lvalue of
  // the reference's own type the binding is the real one, and the overload taking it wins.
  const REFTEMP = '#include <stdio.h>\nstatic void adv(const char *&p) { p++; }\nstatic int pick(const char *&) { return 1; }\nstatic int pick(const char *const &) { return 2; }\n'
    + 'int main() { char buf[] = "ab"; char *q = buf; const char *r = buf; adv(q); adv(r); printf("%c%c %d\\n", *q, *r, pick(r)); return 0; }\n';
  // The documentation's words: the characters written; for the counted form's _TRUNCATE no case, PRISM has none. What does
  // not fit empties the buffer and, once a handler lets the call return, is -1: here there is no handler to call.
  const SECURE = '#define _MSC_VER 1400\n#include <stdio.h>\n#include <stdarg.h>\nstatic int put(const char *f, ...) { char b[6]; va_list a; va_start(a, f); int n = vsprintf_s(b, f, a); va_end(a); printf("%d %s|", n, b); return n; }\n'
    + 'int main() { char b[8]; int n = sprintf_s(b, "a-%d-b", 1); printf("%d %s|", n + 2, b); put("%d", 12345); n = sprintf_s(b, 4, "%d", 12345); printf("%d [%s]", n, b); return 0; }\n';
  const FNVOID = '#include <stdio.h>\nstatic int h(int a) { return a * 3; }\nstruct H { int id; void *fn; };\nstatic H table[] = { 1, h };\n'
    + 'int main() { printf("%d\\n", ((int (*)(int))table[0].fn)(table[0].id + 4)); return 0; }\n';
  // /Zc:wchar_t-, VC 7.1's default: wchar_t IS unsigned short, two bytes, and a pointer to one is a
  // pointer to the other (_start.cpp hands ExtTextOutW an sU16 string).
  const WCHAR = '#include <stdio.h>\nstatic int len(const wchar_t *s) { int n = 0; while (s[n]) n++; return n; }\n'
    + 'int main() { unsigned short s[] = { 104, 105, 0 }; printf("%d %d\\n", (int)sizeof(wchar_t), len(s)); return 0; }\n';
  // C4291's neighbour: an array new with placement arguments takes operator new when no operator new[] is declared.
  const NEWLINE = '#include <stdio.h>\n#include <stdlib.h>\nstatic int asked;\nvoid *operator new(size_t n, const char *, int) { asked = (int)n; return malloc(n); }\n'
    + '#define new new(__FILE__, __LINE__)\nint main() { int *p = new int[6]; p[5] = 1; printf("%d\\n", asked); delete[] p; return 0; }\n';
  const CONDLIT = '#include <stdio.h>\nstatic char *f(char *s) { return s; }\n'
    + 'int main(int c, char **v) { const char *q = "q"; printf("%s %s %s\\n", f(c ? "one" : "b"), f(c ? "b" : q), f(c > 5 ? "b" : q)); return 0; }\n';
  const NEWNEW = NEWLINE.replace('#include <stdlib.h>\n', '#include <stdlib.h>\n#include <new>\nvoid *operator new[](size_t n, int, int) { return malloc(n); }\n');
  option.push(
    ['msvc: a ?: with a string literal on either side converts to char *', out(CONDLIT, 'unit.cpp', MSVC) === 'one b q'],
    ['...refused as g++ would', out(CONDLIT, 'unit.cpp').startsWith('refused')],
    ['msvc: ...and one with none is refused, as cl refuses it (C2664)', out(CONDLIT.replace('"b" : q', 'q : q'), 'unit.cpp', MSVC).startsWith('refused')],
    ['msvc: ...and when the operator new[] there are take other arguments', out(NEWNEW, 'unit.cpp', MSVC) === '24'],
    ['...refused as g++ would', out(NEWNEW, 'unit.cpp').startsWith('refused')],
    ['msvc: new(file, line) T[n] through operator new', out(NEWLINE, 'unit.cpp', MSVC) === '24'],
    ['...refused as g++ would', out(NEWLINE, 'unit.cpp').startsWith('refused')],
    ['msvc: wchar_t is unsigned short (/Zc:wchar_t-)', out(WCHAR, 'unit.cpp', MSVC) === '2 2'],
    ['...refused as g++ would', out(WCHAR, 'unit.cpp').startsWith('refused')],
    ['msvc: its keywords (__int64, __forceinline, __stdcall, __w64, __declspec)', out(KEYWORDS, 'unit.cpp', MSVC) === '6 7'],
    ['...refused as g++ would', out(KEYWORDS, 'unit.cpp').startsWith('refused')],
    ['msvc: a for statement\'s variable outlives the loop and is declared again by the next', out(FORSCOPE, 'unit.cpp', MSVC) === '2412'],
    ['...refused as g++ would', out(FORSCOPE, 'unit.cpp').startsWith('refused')],
    ['msvc: a reference to non-const binds a temporary, after any real binding', out(REFTEMP, 'unit.cpp', MSVC) === 'ab 1'],
    ['...refused as g++ would', out(REFTEMP, 'unit.cpp').startsWith('refused')],
    ['msvc: <stdio.h> since Visual C++ 2005 has the _s forms, the array\'s length deduced', out(SECURE, 'unit.cpp', MSVC) === '7 a-1-b|5 12345|-1 []'],
    ['msvc: and none before', /^refused: .*sprintf_s/.test(out(SECURE.replace('1400', '1310'), 'unit.cpp', MSVC))],
    ['msvc: a function converts to void *', out(FNVOID, 'unit.cpp', MSVC) === '15'],
    ['...refused as g++ would', out(FNVOID, 'unit.cpp').startsWith('refused')],
  );
  /*
   * compiler: "gcc2" -- what the g++ of the 1990s accepted with a warning and today's refuses, as
   * Abuse 2.00 leans on it and Debian 2.0 built it (src/cxx/index.js). Each rule is a program that
   * runs with the option beside the same program refused without it.
   */
  const GCC2 = { compiler: 'gcc2' };
  // tcpip.hpp hands accept() an int * for its socklen_t *.
  const SIGNS = '#include <stdio.h>\nstatic int get(unsigned int *p) { *p = 7; return 1; }\n'
    + 'int main() { int n = 0; get(&n); printf("%d\\n", n); return 0; }\n';
  // demo.c writes a string literal through bFILE::write(void *, size_t): before the standard, a literal was a char[].
  const STRLIT = '#include <stdio.h>\n#include <string.h>\nstatic int len(void *p) { return (int)strlen((char *)p); }\n'
    + 'int main() { printf("%d\\n", len("DEMO,VERSION:2")); return 0; }\n';
  option.push(
    ['gcc2: a pointer converts to the same-sized integer type of the other signedness', out(SIGNS, 'unit.cpp', GCC2) === '7'],
    ['...refused as g++ would', out(SIGNS, 'unit.cpp').startsWith('refused')],
    ['gcc2: a function converts to void *', out(FNVOID, 'unit.cpp', GCC2) === '15'],
    ['gcc2: a string literal converts to void *', out(STRLIT, 'unit.cpp', GCC2) === '14'],
    ['...refused as g++ would', out(STRLIT, 'unit.cpp').startsWith('refused')],
  );
  // Standard C++, no dialect: a data member names the member in its class's member functions even when a
  // class of that name is declared AFTER it -- Abuse's dev.c includes dev.hpp (a member `pmenu`) before
  // pmenu.hpp (class pmenu). g++ and clang print 1; PRISM read `if (pmenu)` as a declaration.
  const LATECLASS = '#include <stdio.h>\nclass W { public: int y; };\nclass D { public: W *a, *menu, *b; int on(); };\n'
    + 'class menu { public: int x; };\nint D::on() { if (menu) return 1; return 0; }\n'
    + 'int main() { D d; W w; d.menu = &w; printf("%d\\n", d.on()); return 0; }\n';
  option.push(['a data member hides a class of its name declared after it', out(LATECLASS, 'unit.cpp') === '1']);
  // Abuse's DOS timing.c, built by Watcom C++ 10: `static chain_on=0,chain_counter=0;`, an int with no type.
  const IMPLICIT = '#include <stdio.h>\nstatic n = 5, m = 2;\nint main() { printf("%d\\n", n * m); return 0; }\n';
  // ...its `void (__interrupt __far *prev_int8)()` and its `#pragma aux cli = "cli"`, a routine for a C++ name.
  const FARPTR = '#include <stdio.h>\nstatic void h() { printf("h\\n"); }\nstatic void (__interrupt __far *p)() = h;\nint main() { p(); return 0; }\n';
  const AUX = '#include <stdio.h>\nvoid quiet();\n#pragma aux quiet = "nop";\nint main() { quiet(); printf("ok\\n"); return 0; }\n';
  option.push(
    ['watcom: a declaration with no type is an int', out(IMPLICIT, 'unit.cpp', { compiler: 'watcom' }) === '10'],
    ['gcc2: the same', out(IMPLICIT, 'unit.cpp', GCC2) === '10'],
    ['...refused as g++ would', out(IMPLICIT, 'unit.cpp').startsWith('refused')],
    ['Watcom\'s __interrupt and __far stand inside a declarator\'s parentheses', out(FARPTR, 'unit.cpp', { compiler: 'watcom' }) === 'h'],
  );
  // Abuse's gamma.c names variables `or`, `og`, `ob`: an identifier to g++ 2.7 (operator only under
  // -foperator-names) and to Watcom C++ 10, an operator to g++ today.
  const ORNAME = '#include <stdio.h>\nint main() { unsigned char or = 7, og = 1; printf("%d\\n", or + og); return 0; }\n';
  // Abuse's linked.hpp: a member function returning `class linked_node *` WITH a body, then a member
  // that names linked_node. Looking the class over ahead took that body's brace for a definition of
  // linked_node, and the next member's mention for `struct ansi {...} ansi;`, hiding the type.
  const ELAB = '#include <stdio.h>\nclass linked_node { public: int v; };\n'
    + 'class linked_list { linked_node *fn; public: class linked_node *first() { return fn; } int unlink(linked_node *p); };\n'
    + 'int linked_list::unlink(linked_node *p) { fn = p; return p->v; }\n'
    + 'int main() { linked_list l; linked_node n; n.v = 9; printf("%d\\n", l.unlink(&n) + (l.first() == &n)); return 0; }\n';
  option.push(
    ['gcc2: `or` is an identifier, as to g++ 2.7', out(ORNAME, 'unit.cpp', GCC2) === '8'],
    ['watcom: the same', out(ORNAME, 'unit.cpp', { compiler: 'watcom' }) === '8'],
    ['...and an operator to g++, which refuses it as a name', out(ORNAME, 'unit.cpp').startsWith('refused')],
    ['a member function returning `class X *` with a body leaves X a type', out(ELAB, 'unit.cpp') === '10'],
  );
  // compileProgram, not compile(): the one-unit path resolves no #pragma aux at all, C or C++.
  const auxRun = (() => {
    try {
      return compileProgram([{ file: 'timing.cpp', source: AUX }],
        { resolve: builtinHeaderResolver({}), memory: 8 << 20, cxx: { compiler: 'watcom' } }).run(['x']).stdout.trim();
    } catch (e) { return `refused: ${e.message.split('\n')[0]}`; }
  })();
  option.push(['a #pragma aux routine defines the C++ function of its name (mangled)', auxRun === 'ok']);
  // What the lowering must never emit, the C front end refuses as gcc does ("array type has
  // incomplete element type") rather than giving the rows a stride of 0.
  const AREA = 'struct Area { short a; short b[4]; };\n';
  const ROWS = '#include <stdio.h>\n#include <stdlib.h>\nstruct Grid { struct Area (*rows)[11]; };\n';
  const MAIN = 'int main(void) { struct Grid g; g.rows = malloc(2 * sizeof *g.rows); printf("%d\\n", (int)((char *)g.rows[1] - (char *)g.rows[0])); return 0; }\n';
  option.push(
    ['C: a pointer to an array of a struct not yet defined is refused', /^refused: .*incomplete element type 'struct Area'/.test(out(ROWS + AREA + MAIN, 'unit.c'))],
    ['...and its rows are sizeof(struct Area[11]) apart once it is', out(AREA + ROWS + MAIN, 'unit.c') === '110'],
  );
  // A function template's instance is a weak external symbol, as g++ makes it: scumm's akos.cpp calls
  // Wiz::decompressWizImage<kWizXMap>, whose body only wiz_he.cpp has.
  const WIZ = 'struct Wiz { template<int type> static int decompress(int x); };\n';
  const two = (() => {
    try {
      return compileProgram([
        { file: 'wiz.cpp', source: `${WIZ}template<int type> int Wiz::decompress(int x) { return x * 10 + type; }\nint wizUse() { return Wiz::decompress<1>(2) + Wiz::decompress<2>(0); }\n` },
        { file: 'akos.cpp', source: `#include <stdio.h>\n${WIZ}int wizUse();\nint main() { printf("%d %d\\n", Wiz::decompress<1>(5), wizUse()); return 0; }\n` },
      ], { resolve: builtinHeaderResolver({}), memory: 8 << 20 }).run(['x']).stdout.trim();
    } catch (e) { return `refused: ${e.message.split('\n')[0]}`; }
  })();
  option.push(['a member template instance defined in one unit is called from another', two === '51 23']);
  // An elaborated \`class X *\` inside a class names ::X ([basic.scope.pdecl]/7). In a unit that sees it
  // before X's definition, the class was made nested -- named Overlay_Mat in C -- so its constructor,
  // defined by the unit that sees X first, was never found (.kkrieger's genoverlay.hpp, GenMaterial).
  const MAT = 'class Mat { public: int n; Mat(); int get(); };\n';
  const elaborated = (() => {
    try {
      return compileProgram([
        { file: 'mat.cpp', source: `${MAT}Mat::Mat() : n(41) {}\nint Mat::get() { return n + 1; }\n` },
        { file: 'overlay.cpp', source: `#include <stdio.h>\nstruct Overlay { class Mat *m; };\n${MAT}int main() { Overlay o; o.m = new Mat; printf("%d\\n", o.m->get()); return 0; }\n` },
      ], { resolve: builtinHeaderResolver({}), memory: 8 << 20 }).run(['x']).stdout.trim();
    } catch (e) { return `refused: ${e.message.split('\n')[0]}`; }
  })();
  option.push(['class X * in a member declaration names ::X, across units', elaborated === '42']);
  // Nothing a program never defines is named: a pure virtual function under a virtual base was.
  const pureSrc = cases.find((c) => c.name === 'virtual-base-pure')?.src ?? '';
  const pureUndefined = (() => { try { return compileProgram([{ file: 'pure.cpp', source: pureSrc }], { resolve: builtinHeaderResolver({}), memory: 8 << 20, collect: true }).undefined ?? []; } catch (e) { return [`refused: ${e.message}`]; } })();
  option.push(['a pure virtual function under a virtual base leaves no name undefined', pureSrc !== '' && pureUndefined.length === 0]);
  // A class's `static const unsigned CAP = 12;` is its value where it is used: no unit defines it, and
  // read as a variable it was storage PRISM made up, holding 0 (String::_builtinCapacity).
  const pinSrc = cases.find((c) => c.name === 'pinned-objects')?.src ?? '';
  const pinLeft = (() => { try { const q = compileProgram([{ file: 'pin.cpp', source: pinSrc }], { resolve: builtinHeaderResolver({}), memory: 8 << 20, collect: true }); return [...(q.undefined ?? []), ...(q.undefinedVars ?? [])].map((u) => u.name); } catch (e) { return [`refused: ${e.message}`]; } })();
  option.push(['a static const member used for its value names no variable', pinSrc !== '' && pinLeft.length === 0]);
  // DECLARE_SINGLETON: `template<> T *Singleton<T>::_singleton = 0;` defines that instance's member in
  // its unit, used there or not; another unit uses it.
  const SING = 'template <class T> struct Singleton { static T *_singleton; static T &instance() { if (!_singleton) _singleton = new T(); return *_singleton; } };\nstruct PM { int n; PM() : n(42) {} };\n';
  const sing = (() => {
    try {
      const q = compileProgram([
        { file: 'plugins.cpp', source: `${SING}template<> PM *Singleton<PM>::_singleton = 0;\nint defined_here = 1;\n` },
        { file: 'main.cpp', source: `#include <stdio.h>\n${SING}int main() { int a = Singleton<PM>::_singleton == 0; int n = Singleton<PM>::instance().n; printf("%d %d %d\\n", a, n, Singleton<PM>::_singleton != 0); return 0; }\n` },
      ], { resolve: builtinHeaderResolver({}), memory: 8 << 20, collect: true });
      // Left undefined, the member would get storage made up for it, holding 0 -- the same output:
      // the check is that it is defined.
      if (q.undefinedVars?.length) return `undefined: ${q.undefinedVars.map((u) => u.name).join(' ')}`;
      return q.run(['x']).stdout.trim();
    } catch (e) { return `refused: ${e.message.split('\n')[0]}`; }
  })();
  option.push(['an explicit specialisation of a static member is defined in its unit, used from another', sing === '1 42 1']);
  // compiler "gcc3": g++ before 3.4 read `Q:: name<` after an opaque qualifier as a template-id with no
  // keyword (STLport 4.6.2's config/stl_gcc.h writes for it); today's g++, and so "gcc", refuses it.
  const G3 = '#include <stdio.h>\ntemplate <class T> struct A { template <class U> struct rebind { typedef A<U> other; }; T v; };\n'
    + 'template <class T, class Al> struct Tr { typedef typename Al:: rebind<T>::other type; };\n'
    + 'int main() { Tr<char, A<int> >::type x; x.v = 65; printf("%d\\n", x.v); return 0; }\n';
  const g3 = (compiler) => { try { return compile(G3, { file: 'g3.cpp', cxx: { compiler } }).run().stdout.trim(); } catch (e) { return `refused: ${e.message.split('\n')[0]}`; } };
  option.push(['gcc3 reads a member template of an opaque qualifier without the keyword', g3('gcc3') === '65']);
  option.push(['gcc refuses it, as g++ 3.4 and later do', g3('gcc').startsWith('refused')]);
  for (const [what, ok] of option) {
    if (ok) { pass++; if (VERBOSE) console.log(`  ok   option: ${what}`); } else fails.push({ c: { name: `option: ${what}` }, why: 'the option did not do that' });
  }
  console.log(`${option.filter(([, ok]) => ok).length}/${option.length} checks of the compile.cxx option`);
}
if (fails.length) {
  console.log(`\n${fails.length} failing:\n`);
  for (const f of fails) console.log(`--- ${f.c.name}\n    ${f.why}\n`);
  process.exit(1);
}
