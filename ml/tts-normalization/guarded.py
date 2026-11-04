"""Experimental rules for unambiguous versions, labelled codes and known names."""

import re

from num2words import num2words


DIGITS = ('ноль', 'один', 'два', 'три', 'четыре', 'пять', 'шесть', 'семь', 'восемь', 'девять')
VERSION = re.compile(r'\b(верси(?:я|и|ю|ей)\s+)([0-9]{1,6}(?:\.[0-9]{1,6})+)(?!\w|\.[0-9])', re.IGNORECASE)
CODE = re.compile(r'\b(код(?:а|у|ом|е)?\s+)(0[0-9]+)\b', re.IGNORECASE)
NAMES = {'rtx': 'эр-ти-экс', 'github': 'гитхаб', 'typescript': 'тайпскрипт', 'wi-fi': 'вай-фай', 'bluetooth': 'блютуз'}
NAME = re.compile(r'(?<!\w)(?:' + '|'.join(map(re.escape, NAMES)) + r')(?!\w)', re.IGNORECASE)


def spell_digits(token):
    return ' '.join(DIGITS[int(digit)] for digit in token)


def spell_version(match):
    components = match[2].split('.')
    spoken = [spell_digits(part) if len(part) > 1 and part.startswith('0') else num2words(int(part), lang='ru')
              for part in components]
    return match[1] + ' точка '.join(spoken)


def prepare_spans(text, *, replace_names=True):
    text = VERSION.sub(spell_version, text)
    text = CODE.sub(lambda match: match[1] + spell_digits(match[2]), text)
    if replace_names:
        text = NAME.sub(lambda match: NAMES[match[0].casefold()], text)
    return text
