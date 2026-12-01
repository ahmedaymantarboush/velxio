"""ESP-IDF setup questions: where is it, may Velxio download anything.

Velxio derives the IDF environment by itself, but it never downloads on its own. When tools or
submodules are missing the compile fails with a question; these endpoints are how the answer
arrives (run.sh asks the same questions in the terminal).
"""
from __future__ import annotations

import asyncio
from typing import Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.services import idf_discovery as d

router = APIRouter()


class PathBody(BaseModel):
    path: str


class ConsentBody(BaseModel):
    install_tools: Optional[bool] = None
    update_submodules: Optional[bool] = None


def _selected() -> Optional[d.IdfInstall]:
    return d.best()


@router.get('/status')
async def status() -> dict:
    inst = _selected()
    if inst is None:
        return {'found': False, 'message': 'No ESP-IDF found. POST /api/idf/path with the folder of an existing ESP-IDF.'}
    try:
        d.idf_export_env(inst)
        tools = True
    except d.IdfEnvError:
        tools = False
    return {
        'found': True, 'idf_path': inst.path, 'version': inst.version, 'tools_installed': tools,
        'stale_submodules': d.stale_submodules(inst.path),
        'consent': {'install_tools': d.get_consent('install', inst.path),
                    'update_submodules': d.get_consent('submodules', inst.path)},
    }


@router.post('/path')
async def set_path(body: PathBody) -> dict:
    ok, msg = d.save_idf_path(body.path)
    if not ok:
        raise HTTPException(status_code=400, detail=msg)
    inst = _selected()
    return {'ok': True, 'idf_path': inst.path if inst else body.path}


@router.post('/consent')
async def consent(body: ConsentBody) -> dict:
    inst = _selected()
    if inst is None:
        raise HTTPException(status_code=400, detail='No ESP-IDF found; set the path first (POST /api/idf/path).')
    done: dict = {}
    loop = asyncio.get_running_loop()
    if body.install_tools is not None:
        d.set_consent('install', inst.path, body.install_tools)
        if body.install_tools:
            logs: list[str] = []
            try:
                await loop.run_in_executor(None, lambda: d.idf_env_auto(inst.path, '', log=logs.append))
                done['tools'] = 'installed'
            except d.IdfEnvError as exc:
                raise HTTPException(status_code=500, detail=str(exc))
    if body.update_submodules is not None:
        d.set_consent('submodules', inst.path, body.update_submodules)
        if body.update_submodules:
            d._SUBMODULES_DONE.discard(__import__('os').path.realpath(inst.path))
            logs2: list[str] = []
            done['submodules_updated'] = await loop.run_in_executor(
                None, lambda: d.ensure_submodules(inst.path, log=logs2.append))
    return {'ok': True, **done}
