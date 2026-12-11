from typing import Any, Dict, List, Optional
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.auth import get_current_admin, resolve_user_tenant_schema
from app.core.database import get_db
from app.models.domain import AdminUser
from app.services.ai_chatbot_service import run_ai_chatbot_query

router = APIRouter(prefix="/ai-chat", tags=["AI Assistant Chatbot"])


class ChatHistoryItem(BaseModel):
    role: str
    content: str


class AIChatQueryRequest(BaseModel):
    message: str
    history: Optional[List[ChatHistoryItem]] = None


class AIChatQueryResponse(BaseModel):
    reply: str
    api_called: str
    endpoint: str
    params: Dict[str, Any]
    count: Optional[int] = None
    data: Any = None
    mode: str


@router.post("/query", response_model=AIChatQueryResponse)
async def ai_chat_query(
    payload: AIChatQueryRequest,
    db_session: AsyncSession = Depends(get_db),
    current_user: AdminUser = Depends(get_current_admin),
):
    msg = (payload.message or "").strip()
    if not msg:
        raise HTTPException(status_code=400, detail="Message cannot be empty")

    tenant_schema = await resolve_user_tenant_schema(current_user, db_session)
    history = [{"role": h.role, "content": h.content} for h in (payload.history or [])]

    try:
        result = await run_ai_chatbot_query(
            message=msg,
            history=history,
            current_user=current_user,
            tenant_schema=tenant_schema,
            db_session=db_session,
        )
        return result
    except PermissionError as perm_err:
        raise HTTPException(status_code=403, detail=str(perm_err))
