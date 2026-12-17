# Fonts

assets/fonts/SkeyprSerif-*.ttf are Nanum Myeongjo (SIL OFL) with 53 accented Latin letters added. The original has none, so iOS drew those letters in a fallback font that read as bold. The accents are built from the font's own outlines. tools/build-font.py regenerates them and needs fonttools.
