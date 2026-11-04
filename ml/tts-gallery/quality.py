"""Transparent ASR text-distance diagnostics; never a naturalness score."""
import re

def normalize(text):
    return ' '.join(re.findall(r'[^\W_]+',text.lower().replace('ё','е'),flags=re.UNICODE))

def distance(a,b):
    previous=list(range(len(b)+1))
    for i,x in enumerate(a,1):
        current=[i]
        for j,y in enumerate(b,1):
            current.append(min(current[-1]+1,previous[j]+1,previous[j-1]+(x!=y)))
        previous=current
    return previous[-1]

def metrics(source, recognized):
    a,b=normalize(source),normalize(recognized)
    if not a: return None
    words=a.split()
    # CER counts characters including the normalized single word separator.
    we,ce=distance(words,b.split()),distance(a,b)
    return {'wordErrors':we,'words':len(words),'charErrors':ce,'chars':len(a),'wer':we/len(words),'cer':ce/len(a)}
