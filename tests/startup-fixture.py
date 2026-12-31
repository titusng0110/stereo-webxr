"""Build mixed-dimension 150-photo Store and Deflate benchmarks from quest-fixture.py."""
from pathlib import Path
from zipfile import ZipFile, ZIP_STORED, ZIP_DEFLATED
folder = Path('test-results')
with ZipFile(folder/'quest.zip') as src:
    for label,method in [('store',ZIP_STORED),('deflate',ZIP_DEFLATED)]:
        path=folder/f'startup-{label}.zip'
        with ZipFile(path,'w',compression=method,compresslevel=1) as dest:
            for i in range(150):
                dest.writestr(f'{i+1}.jpg',src.read(f'{i%31+1}.jpg'))
        print(path,path.stat().st_size,flush=True)
