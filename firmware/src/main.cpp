/*
 * Terminal de Préstamos - Laboratorio de Prototipos
 * Universidad Mesoamericana
 *
 * ESP32 + PN532 (modo I2C)
 * Lee el UID de cualquier tarjeta/tag NFC acercado al lector
 * y lo envía al backend. El backend decide si es un estudiante
 * o un equipo, y si corresponde abrir o cerrar un préstamo.
 */

#include <Wire.h>
#include <WiFi.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <Adafruit_PN532.h>
#include "config.h"

Adafruit_PN532 nfc(-1, -1); // usa Wire (I2C)

unsigned long ultimaLectura = 0;
const unsigned long ANTIRREBOTE_MS = 2000;

void conectarWiFi() {
  Serial.print("Conectando a WiFi");
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
  }
  Serial.println("\nConectado. IP: " + WiFi.localIP().toString());
}

String uidToString(uint8_t* uid, uint8_t uidLength) {
  String resultado = "";
  for (uint8_t i = 0; i < uidLength; i++) {
    if (uid[i] < 0x10) resultado += "0";
    resultado += String(uid[i], HEX);
  }
  resultado.toUpperCase();
  return resultado;
}

void enviarEvento(String uid) {
  if (WiFi.status() != WL_CONNECTED) {
    Serial.println("Sin WiFi, reintentando...");
    conectarWiFi();
    return;
  }

  HTTPClient http;
  http.begin(BACKEND_URL);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("X-API-Key", API_KEY);

  JsonDocument doc;
  doc["uid"] = uid;
  doc["reader_id"] = READER_ID;
  String payload;
  serializeJson(doc, payload);

  int codigoRespuesta = http.POST(payload);

  if (codigoRespuesta > 0) {
    Serial.println("Respuesta del backend: " + http.getString());
  } else {
    Serial.println("Error al conectar con el backend: " + String(codigoRespuesta));
  }

  http.end();
}

void setup() {
  Serial.begin(115200);
  Wire.begin(21, 22); // SDA, SCL

  nfc.begin();
  if (!nfc.getFirmwareVersion()) {
    Serial.println("No se encontró el módulo PN532. Revisa el cableado y el modo I2C.");
    while (1) delay(1000);
  }
  nfc.SAMConfig();
  Serial.println("Lector PN532 listo.");

  conectarWiFi();
}

void loop() {
  uint8_t uid[7];
  uint8_t uidLength;

  if (nfc.readPassiveTargetID(PN532_MIFARE_ISO14443A, uid, &uidLength, 100)) {
    unsigned long ahora = millis();
    if (ahora - ultimaLectura > ANTIRREBOTE_MS) {
      String uidStr = uidToString(uid, uidLength);
      Serial.println("Tag detectado, UID: " + uidStr);
      enviarEvento(uidStr);
      ultimaLectura = ahora;
    }
  }
}
