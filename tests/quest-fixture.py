"""Synthetic, local-only album with roughly 5 MB per JPEG."""
import io
from pathlib import Path
from zipfile import ZipFile, ZIP_STORED
from PIL import Image

folder = Path('test-results')
folder.mkdir(exist_ok=True)
album = folder / 'quest.zip'
with ZipFile(album, 'w', compression=ZIP_STORED) as zip_file:
    for index in range(31):
        # Mostly same-size photos, with occasional new aspect ratios.
        width = 4000 if index % 6 == 5 else 3000
        height = 3000
        noise = Image.effect_noise((width, height), 22)
        left = Image.blend(noise.convert('RGB'), Image.new('RGB', noise.size, '#ff0000'), .45)
        right = Image.blend(noise.convert('RGB'), Image.new('RGB', noise.size, '#0000ff'), .45)
        pair = Image.new('RGB', (width*2,height))
        pair.paste(left)
        pair.paste(right,(width,0))
        out = io.BytesIO()
        pair.save(out,format='JPEG', quality=79)
        zip_file.writestr(f'{index+1}.jpg',out.getvalue())
        print(index+1, out.tell(),flush=True)
print(album,album.stat().st_size)
