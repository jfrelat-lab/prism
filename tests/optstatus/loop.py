# loop.py -- Python work for tools/gate-optstatus.mjs, run by Blender's libpython (blender -b -P):
# enough opcodes, of enough kinds, that PyEval_EvalFrameEx is hot and V8 has had every chance to
# optimise it. What it computes is printed so a run that did not do the work is seen.

def primes(n):
    sieve = [True] * n
    out = []
    for i in range(2, n):
        if sieve[i]:
            out.append(i)
            for j in range(i * i, n, i):
                sieve[j] = False
    return out

class Acc(object):
    def __init__(self):
        self.total = 0
        self.seen = {}
    def add(self, k, v):
        self.total += v
        self.seen[k] = self.seen.get(k, 0) + 1

acc = Acc()
for rnd in range(6):
    ps = primes(20000)
    for p in ps:
        acc.add(str(p % 97), p & 255)
    words = ' '.join([str(x) for x in ps[:2000]]).split()
    acc.add('w', len(words))

print 'optstatus loop: %d primes, total %d, %d keys' % (len(ps), acc.total, len(acc.seen))
