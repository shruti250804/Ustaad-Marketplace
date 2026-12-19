from fastapi import FastAPI
from pydantic import BaseModel, Field
from app.sentiment.analyzer import DeterministicSentimentAnalyzer
from app.trust_score.calculator import calculate
from app.ranking.calculator import rank
app = FastAPI(title="Ustaad Explainable AI Service", version="1.0.0")
analyzer = DeterministicSentimentAnalyzer()
class TextRequest(BaseModel): text: str = Field(min_length=1, max_length=5000)
class ScoreRequest(BaseModel):
    values: dict[str, float]
    penalties: float = 0
class ServiceMatchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=100)
    candidates: list[str] = Field(min_length=1, max_length=100)
SERVICE_GROUPS = [
    {"cleaner", "cleaning", "sweeper", "safai", "housekeeping", "maid", "janitor"},
    {"carpenter", "carpentry", "woodworker", "furniture"},
    {"electrician", "electrical", "wiring", "bijli"},
    {"plumber", "plumbing", "pipe", "tap"},
    {"painter", "painting", "whitewash"},
]
@app.get("/health")
def health(): return {"status": "ok"}
@app.post("/sentiment/analyze")
def sentiment(request: TextRequest): return analyzer.analyze(request.text)
@app.post("/trust-score/calculate")
def trust(request: ScoreRequest): return calculate(request.values, request.penalties)
@app.post("/ranking/calculate")
def ranking(request: ScoreRequest): return rank(request.values)
@app.post("/service-match/calculate")
def service_match(request: ServiceMatchRequest):
    q = request.query.lower()
    scores = []
    for candidate in request.candidates:
        c = candidate.lower()
        score = 1.0 if q in c or c in q else 0.0
        if not score:
            score = 0.9 if any(any(x in q for x in group) and any(x in c for x in group) for group in SERVICE_GROUPS) else 0.0
        scores.append({"candidate": candidate, "score": score, "explanation": "semantic synonym match" if score == 0.9 else "text match" if score else "no match"})
    return {"modelVersion": "explainable-service-match-v1", "matches": scores}

from app.identity import router as identity_router
app.include_router(identity_router)
