# Run with Python 3 and Pillow to generate local-only threshold fixtures.
from PIL import Image
from pathlib import Path
folder = Path("test-results")
folder.mkdir(exist_ok=True)
for w,h in [(12000,3999),(12000,4000),(12000,4001),(16000,6000)]:
    image = Image.new("RGB", (w,h), (225,20,12))
    image.paste((10,25,200), (w//2,0,w,h))
    image.save(folder / f"{w}-{h}.jpg", quality=95)
    image.close()
