import time
import logging
from collections import defaultdict, deque
from typing import Deque, Dict, Optional
from fastapi import Request, HTTPException, status
from app.core.config import settings

logger = logging.getLogger("rate_limiter")


class RateLimiter:
    """
    Sliding-window rate limiter for FastAPI endpoints.
    Uses Redis (when REDIS_URL is reachable) for multi-worker consistency,
    with automatic graceful fallback to per-process in-memory buckets.
    """

    def __init__(self, max_requests: int = 10, window_seconds: int = 60, name: str = "default"):
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self.name = name
        self._hits: Dict[str, Deque[float]] = defaultdict(deque)
        self._redis_client = None
        self._redis_checked = False

    async def _get_redis(self) -> Optional[object]:
        if self._redis_checked:
            return self._redis_client
        self._redis_checked = True
        try:
            import redis.asyncio as aioredis
            client = aioredis.from_url(settings.REDIS_URL, decode_responses=True, socket_connect_timeout=1)
            await client.ping()
            self._redis_client = client
            logger.info(f"RateLimiter [{self.name}] connected to Redis.")
        except Exception:
            self._redis_client = None
        return self._redis_client

    def _get_client_ip(self, request: Request) -> str:
        cf_ip = request.headers.get("cf-connecting-ip")
        if cf_ip:
            return cf_ip.strip()
        xff = request.headers.get("x-forwarded-for")
        if xff:
            return xff.split(",")[0].strip()
        return request.client.host if request.client else "unknown"

    async def __call__(self, request: Request) -> None:
        client_ip = self._get_client_ip(request)
        redis_client = await self._get_redis()

        if redis_client is not None:
            try:
                key = f"rl:{self.name}:{client_ip}"
                count = await redis_client.incr(key)
                if count == 1:
                    await redis_client.expire(key, self.window_seconds)
                if count > self.max_requests:
                    ttl = await redis_client.ttl(key)
                    retry_after = max(1, int(ttl if ttl and ttl > 0 else self.window_seconds))
                    logger.warning(f"Rate limit exceeded [{self.name}] for IP {client_ip} (Redis)")
                    raise HTTPException(
                        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                        detail="Too many requests. Please wait a moment and try again.",
                        headers={"Retry-After": str(retry_after)},
                    )
                return
            except HTTPException:
                raise
            except Exception:
                pass

        now = time.monotonic()
        cutoff = now - self.window_seconds
        bucket = self._hits[client_ip]

        while bucket and bucket[0] <= cutoff:
            bucket.popleft()

        if len(bucket) >= self.max_requests:
            retry_after = max(1, int(self.window_seconds - (now - bucket[0])))
            logger.warning(f"Rate limit exceeded [{self.name}] for IP {client_ip}")
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many requests. Please wait a moment and try again.",
                headers={"Retry-After": str(retry_after)},
            )

        bucket.append(now)


login_rate_limiter = RateLimiter(max_requests=10, window_seconds=60, name="auth_login")
webhook_rate_limiter = RateLimiter(max_requests=120, window_seconds=60, name="whatsapp_webhook")
