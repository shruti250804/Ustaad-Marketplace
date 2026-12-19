import base64
import io
from PIL import Image
from fastapi.testclient import TestClient
from app.main import app
from app import identity

client = TestClient(app)

def blank_image():
    f=io.BytesIO(); Image.new("RGB",(96,96),"white").save(f,format="PNG")
    return base64.b64encode(f.getvalue()).decode()

def test_similarity_bands():
    assert identity.similarity_band(.65) == "SIMILAR"
    assert identity.similarity_band(.35) == "UNCERTAIN"
    assert identity.similarity_band(.10) == "LOW_SIMILARITY"

def test_internal_endpoint(monkeypatch):
    monkeypatch.setenv("IDENTITY_AI_TOKEN","test-secret")
    assert client.post("/identity/analyze",json={}).status_code == 403
    assert client.post("/identity/analyze",headers={"x-identity-token":"test-secret"},json={}).status_code == 400

def test_blank_images_not_approved(monkeypatch):
    monkeypatch.setenv("IDENTITY_AI_TOKEN","test-secret")
    monkeypatch.setattr(identity,"ocr_signal",lambda img:"TEXT_UNCLEAR")
    monkeypatch.setattr(identity,"models",lambda:(object(),object()))
    monkeypatch.setattr(identity,"detect",lambda detector,img:[])
    result=client.post("/identity/analyze",headers={"x-identity-token":"test-secret"},
                       json={"document":blank_image(),"selfie":blank_image()})
    assert result.status_code == 200
    data=result.json()
    assert data["face"] == "NO_SINGLE_FACE"
    assert data["similarity"] is None
    assert data["motion"] == "NOT_REQUESTED"
    assert "APPROVED" not in str(data)

def test_undecodable_image(monkeypatch):
    monkeypatch.setenv("IDENTITY_AI_TOKEN","test-secret")
    result=client.post("/identity/analyze",headers={"x-identity-token":"test-secret"},
                       json={"document":"x"*32,"selfie":blank_image()})
    assert result.status_code == 400

def test_real_model_loads_when_bundled():
    import os
    root=os.getenv("IDENTITY_MODEL_DIR","/app/models")
    if not (os.path.isfile(os.path.join(root,"yunet.onnx")) and os.path.isfile(os.path.join(root,"sface.onnx"))):
        import pytest
        pytest.skip("Model files are downloaded at Docker build")
    detector,recognizer=identity.models()
    assert recognizer is not None
    assert len(identity.detect(detector,identity.decode(blank_image()))) == 0
