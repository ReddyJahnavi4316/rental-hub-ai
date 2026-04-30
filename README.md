# Rental Hub – AI-Based Rental Management System

## Overview
Rental Hub is a full-stack rental platform that connects tenants and property owners. It integrates AI features to improve trust, personalization, and decision-making.

## Tech Stack
- Frontend: Next.js, Tailwind CSS
- Backend: Node.js, Express.js
- Database: PostgreSQL
- Authentication: JWT
- AI Integration: OpenAI APIs

## Key Features

### 1. Recommendation System
- Uses embedding-based similarity
- Applies cosine similarity to suggest relevant properties

### 2. Fake Listing Detection
- Multi-stage pipeline:
  - SHA-256 hashing (exact duplicates)
  - Perceptual hashing (pHash)
  - AI-based image comparison

### 3. Sentiment Analysis
- Classifies reviews into:
  - Positive
  - Neutral
  - Negative

### 4. Booking System
- Structured workflow (accept/reject logic)
- Auto-handling of multiple requests

### 5. Area Rating System
- Evaluates:
  - Safety
  - Traffic
  - Noise
  - Water availability

## Architecture
- Client-server architecture with REST APIs
- AI module integrated with backend
- PostgreSQL for structured data storage

## Future Enhancements
- Cloud deployment
- Real-time notifications
- Scalable microservices architecture
