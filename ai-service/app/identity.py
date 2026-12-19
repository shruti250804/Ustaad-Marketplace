"""Local-only reviewer assistance. Outputs are signals, not an identity decision."""
import base64
import binascii
import hmac
import io
import os
import re
import subprocess
import threading
import warnings
from functools import lru_cache

import cv2
import numpy as np
from PIL import Image, ImageOps, UnidentifiedImageError
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field, ValidationError
from starlette.concurrency import run_in_threadpool

router = APIRouter()
MAX_BODY = 7_000_000
MAX_PIXELS = 12_000_000
Image.MAX_IMAGE_PIXELS = MAX_PIXELS
_lock = threading.BoundedSemaphore(1)
cv2.setNumThreads(2)

class Samples(BaseModel):
    document: str = Field(min_length=20, max_length=2_800_000)
    selfie: str = Field(min_length=20, max_length=2_800_000)
    motionFrame: str | None = Field(default=None, max_length=1_140_000)

def decode(encoded: str):
    raw = base64.b64decode(encoded, validate=True)
    if len(raw) > 2_000_000:
        raise ValueError("too large")
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        with Image.open(io.BytesIO(raw)) as im:
            if im.format not in ("JPEG", "PNG") or im.width * im.height > MAX_PIXELS:
                raise ValueError("unsupported image")
            im = ImageOps.exif_transpose(im).convert("RGB")
            im.thumbnail((1280, 1280))
            return cv2.cvtColor(np.asarray(im), cv2.COLOR_RGB2BGR)

@lru_cache(maxsize=1)
def models():
    root = os.getenv("IDENTITY_MODEL_DIR", "/app/models")
    detector = cv2.FaceDetectorYN.create(os.path.join(root, "yunet.onnx"), "", (320, 320), 0.85, 0.3, 5000)
    recognizer = cv2.FaceRecognizerSF.create(os.path.join(root, "sface.onnx"), "")
    return detector, recognizer

def detect(detector, img):
    detector.setInputSize((img.shape[1], img.shape[0]))
    _, faces = detector.detect(img)
    return [] if faces is None else list(faces)

def adequate(img, face):
    x,y,w,h = [int(v) for v in face[:4]]
    crop = img[max(0,y):min(img.shape[0],y+h),max(0,x):min(img.shape[1],x+w)]
    if min(w,h) < 45 or crop.size == 0:
        return False
    gray = cv2.cvtColor(crop,cv2.COLOR_BGR2GRAY)
    return 25 < float(gray.mean()) < 235 and float(cv2.Laplacian(gray,cv2.CV_64F).var()) >= 12

def feature(recognizer,img,face):
    return recognizer.feature(recognizer.alignCrop(img,face))

def similarity(recognizer,a,b):
    score = float(recognizer.match(a,b,cv2.FaceRecognizerSF_FR_COSINE))
    if not np.isfinite(score):
        raise ValueError("invalid score")
    return max(-1.0,min(1.0,score))

def similarity_band(score):
    # Illustrative conservative bands; not calibrated for Aadhaar portraits.
    return "SIMILAR" if score >= 0.45 else "LOW_SIMILARITY" if score < 0.30 else "UNCERTAIN"

def ocr_signal(img):
    # OCR remains in process memory. Do not return or store names, numbers or text.
    try:
        ok,png = cv2.imencode(".png", img)
        if not ok:
            return "UNAVAILABLE"
        result = subprocess.run(["tesseract","stdin","stdout","-l","eng+hin","--psm","11"],
            input=png.tobytes(), capture_output=True, timeout=6, check=True)
        words = re.findall(r"\w+",result.stdout.decode("utf-8",errors="ignore"))
        return "TEXT_DETECTED" if len(words) >= 3 else "TEXT_UNCLEAR"
    except (OSError,subprocess.SubprocessError):
        return "UNAVAILABLE"

def motion_signal(detector,recognizer,selfie,face,embedding,second):
    if second is None:
        return "NOT_REQUESTED"
    faces = detect(detector,second)
    if len(faces)!=1 or not adequate(second,faces[0]):
        return "MOVEMENT_UNCLEAR"
    follow = faces[0]
    same = similarity(recognizer,embedding,feature(recognizer,second,follow))
    center = lambda f,img: float(f[0]+f[2]/2)/img.shape[1]
    size = lambda f,img: float(f[2])/img.shape[1]
    movement = abs(center(face,selfie)-center(follow,second))
    scale = abs(size(face,selfie)-size(follow,second))
    return "MOVEMENT_OBSERVED" if same >= 0.45 and (movement >= 0.10 or scale >= 0.10) else "MOVEMENT_UNCLEAR"

def analyze(samples: Samples):
    if not _lock.acquire(blocking=False):
        raise HTTPException(503,"Identity assistance is busy")
    try:
        try:
            doc,selfie = decode(samples.document),decode(samples.selfie)
            second = decode(samples.motionFrame) if samples.motionFrame else None
        except (ValueError,binascii.Error,OSError,UnidentifiedImageError,Image.DecompressionBombError,Image.DecompressionBombWarning):
            raise HTTPException(400,"Invalid or oversized image")
        result = {"state":"ANALYZED","model":"YuNet/SFace + Tesseract",
                  "ocr":ocr_signal(doc),"face":"UNAVAILABLE","similarity":None,
                  "motion":"NOT_REQUESTED" if second is None else "UNAVAILABLE"}
        try:
            detector, recognizer = models()
            df,sf = detect(detector,doc),detect(detector,selfie)
            result.update(documentFaces=min(len(df),50),selfieFaces=min(len(sf),50))
            if len(df)!=1 or len(sf)!=1:
                result["face"]="NO_SINGLE_FACE"
            elif not adequate(doc,df[0]) or not adequate(selfie,sf[0]):
                result["face"]="POOR_QUALITY"
            else:
                a,b = feature(recognizer,doc,df[0]),feature(recognizer,selfie,sf[0])
                score = similarity(recognizer,a,b)
                result.update(face=similarity_band(score),similarity=round(score,3))
                result["motion"] = motion_signal(detector,recognizer,selfie,sf[0],b,second)
        except (cv2.error,ValueError,OSError):
            pass  # OCR may still be useful; never pretend the unavailable model matched.
        return result
    finally:
        _lock.release()

@router.post("/identity/analyze")
async def identity(request: Request):
    token = os.getenv("IDENTITY_AI_TOKEN","")
    provided = request.headers.get("x-identity-token","")
    if not token or not hmac.compare_digest(token,provided):
        raise HTTPException(403,"Internal service only")
    data = bytearray()
    async for chunk in request.stream():
        if len(data)+len(chunk) > MAX_BODY:
            raise HTTPException(413,"Request too large")
        data.extend(chunk)
    try:
        samples = Samples.model_validate_json(data)
    except ValidationError:
        raise HTTPException(400,"Invalid identity request")
    return await run_in_threadpool(analyze,samples)
