"""社区谱面格式的缓动编号参考，供后续适配时核对。"""

import math


def easing(kind, x):
    bases = {
        'sine': lambda t: 1 - math.cos(t * math.pi / 2),
        'quad': lambda t: t ** 2, 'cubic': lambda t: t ** 3,
        'quart': lambda t: t ** 4, 'quint': lambda t: t ** 5,
        'expo': lambda t: 2 ** (10 * (t - 1)),
        'circ': lambda t: 1 - math.sqrt(max(0, 1 - t * t)),
        'back': lambda t: 2.70158 * t ** 3 - 1.70158 * t ** 2,
    }
    modes = [None, None, ('sine', 'out'), ('sine', 'in'),
             ('quad', 'out'), ('quad', 'in'), ('sine', 'both'), ('quad', 'both'),
             ('cubic', 'out'), ('cubic', 'in'), ('quart', 'out'), ('quart', 'in'),
             ('cubic', 'both'), ('quart', 'both'), ('quint', 'out'), ('quint', 'in'),
             ('expo', 'out'), ('expo', 'in'), ('circ', 'out'), ('circ', 'in'),
             ('back', 'out'), ('back', 'in'), ('circ', 'both'), ('back', 'both')]
    if kind in (0, 1):
        return x
    if kind >= len(modes):
        raise ValueError(f'Unsupported oracle easing {kind}; add an explicit definition')
    name, mode = modes[kind]
    f = bases[name]
    if mode == 'in':
        return f(x)
    if mode == 'out':
        return 1 - f(1 - x)
    return f(2 * x) / 2 if x < .5 else 1 - f(2 - 2 * x) / 2
