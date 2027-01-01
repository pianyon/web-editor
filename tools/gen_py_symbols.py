"""Python標準ライブラリの補完データを web/src/data/python.json に書き出す。

読み込むだけで副作用のあるモジュール（antigravity など）を避けるため、対象は明示した一覧に限る。
"""

import importlib
import inspect
import json
import pathlib
import re

MODULES = """
abc argparse array ast asyncio base64 bisect builtins calendar cmath codecs collections
collections.abc concurrent.futures configparser contextlib copy csv dataclasses datetime decimal
difflib email email.message email.mime.multipart email.mime.text enum errno fcntl filecmp fileinput
fnmatch fractions functools gc getpass glob gzip hashlib heapq hmac html html.parser http
http.client http.cookiejar http.cookies http.server importlib inspect io ipaddress itertools json
locale logging logging.handlers math mimetypes multiprocessing numbers operator os os.path pathlib
pickle platform pprint queue random re sched secrets select shlex shutil signal smtplib socket
socketserver sqlite3 ssl stat statistics string struct subprocess sys tarfile tempfile textwrap
threading time timeit traceback types typing unicodedata unittest unittest.mock urllib urllib.error
urllib.parse urllib.request uuid warnings weakref xml.etree.ElementTree zipfile zlib zoneinfo
""".split()

# dir() では見えない、インスタンス生成時に付く属性
INSTANCE_ATTRS = {
    "subprocess.CompletedProcess": ["args", "returncode", "stdout", "stderr"],
    "subprocess.Popen": ["args", "stdin", "stdout", "stderr", "pid", "returncode"],
    "argparse.Namespace": [],
    "logging.Logger": ["name", "level", "handlers", "parent", "propagate"],
}


def signature(obj):
    try:
        text = str(inspect.signature(obj))
    except (TypeError, ValueError):
        return ""
    text = re.sub(r"\((self|cls|\$self|/)(, /)?(, )?", "(", text, count=1)
    text = re.sub(r" at 0x[0-9a-f]+", "", text)
    return text if len(text) <= 90 else text[:88] + "…)"


def kind(obj):
    if inspect.ismodule(obj):
        return "namespace"
    if inspect.isclass(obj):
        return "class"
    return "function" if callable(obj) else "variable"


def members(owner, method=False):
    rows = []
    for name in sorted(dir(owner)):
        if name.startswith("_"):
            continue
        try:
            obj = getattr(owner, name)
        except AttributeError:
            continue
        k = kind(obj)
        if method:
            k = {"function": "method", "variable": "property"}.get(k, k)
        sig = signature(obj) if k in ("function", "method", "class") else ""
        rows.append([name, k, sig] if sig else [name, k])
    return rows


table = {}
for mod_name in MODULES:
    mod = importlib.import_module(mod_name)
    public = getattr(mod, "__all__", None)
    rows = [
        row
        for row in members(mod)
        # 内部で import しているだけのモジュールは候補に出さない
        if row[1] != "namespace"
        or f"{mod_name}.{row[0]}" in MODULES
        or (public and row[0] in public)
    ]
    table[mod_name] = rows
    for name, k, *_ in rows:
        cls = getattr(mod, name)
        if k != "class" or (
            issubclass(cls, BaseException) and mod_name == "builtins"
        ):
            continue
        key = f"{mod_name}.{name}"
        extra = [[a, "property"] for a in INSTANCE_ATTRS.get(key, [])]
        table[key] = extra + members(cls, method=True)

out = pathlib.Path(__file__).parent.parent / "web/src/data/python.json"
out.parent.mkdir(parents=True, exist_ok=True)
out.write_text(json.dumps(table, ensure_ascii=False, separators=(",", ":")))
print(f"{out.name}: {len(table)} entries, {out.stat().st_size // 1024} KB")
