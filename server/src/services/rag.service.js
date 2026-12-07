import {
  ChatGoogleGenerativeAI,
  GoogleGenerativeAIEmbeddings,
} from "@langchain/google-genai";
import { HumanMessage } from "@langchain/core/messages";

import { MongoDBAtlasVectorSearch } from "@langchain/mongodb";
import connectDB from "../config/database.config.js";

import path from "path";
import { fileURLToPath } from "url";

import { TextLoader } from "@langchain/classic/document_loaders/fs/text";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const vectorIndexName =
  process.env.MONGODB_VECTOR_INDEX || "edureach_vector_index";

const getMongoClient = async () => {
  return connectDB();
};

const getEmbeddings = () => {
  if (!process.env.GOOGLE_API_KEY) {
    throw new Error("GOOGLE_API_KEY is not set in .env!");
  }
  return new GoogleGenerativeAIEmbeddings({
    apiKey: process.env.GOOGLE_API_KEY,
    model: "gemini-embedding-001",
  });
};

export const getVectorStore = async () => {
  const client = await getMongoClient();
  const collection = client.db("edureach_db").collection("knowledge_docs");
  return new MongoDBAtlasVectorSearch(getEmbeddings(), {
    collection: collection,
    indexName: vectorIndexName,
    textKey: "text",
    embeddingKey: "embedding",
  });
};

export const initializeKnowledgeBase = async () => {
  const client = await getMongoClient();
  const collection = client.db("edureach_db").collection("knowledge_docs");

  // Check if docs exist WITH valid (non-empty) embeddings
  const docWithEmbedding = await collection.findOne({
    embedding: { $exists: true, $not: { $size: 0 } },
  });

  if (docWithEmbedding) {
    const count = await collection.countDocuments();
    console.log(` Knowledge base ready (${count} chunks with embeddings)`);
    return;
  }

  // Delete old chunks before re-indexing
  await collection.deleteMany({});
  console.log(" Indexing knowledge base...");

  // Initialize the embedding model and validate the API key
  const embeddings = getEmbeddings();
  try {
    const testResult = await embeddings.embedQuery("test");
    console.log(` API key OK — embedding dimensions: ${testResult.length}`);
  } catch (error) {
    console.error(" Embedding test failed!");
    console.error("   Error:", error.message || error);
    console.error("   Get key from: https://aistudio.google.com/apikey");
    throw error;
  }

  // Read the college data and validate content
  const filePath = path.join(
    __dirname,
    "../../knowledge-base/edureach-knowledge.txt",
  );
  const loader = new TextLoader(filePath);
  const docs = await loader.load();
  if (docs.length === 0) {
    throw new Error("No documents found in knowledge base file");
  }
  const totalCharacters = docs.reduce(
    (sum, doc) => sum + doc.pageContent.length,
    0,
  );
  console.log(`    Loaded ${totalCharacters} characters`);

  // Split into smaller chunks
  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: 1000,
    chunkOverlap: 200,
  });
  const allSplits = await splitter.splitDocuments(docs);
  console.log(`    Split into ${allSplits.length} chunks`);

  // Convert chunks to embeddings and store them
  const vectorStore = new MongoDBAtlasVectorSearch(embeddings, {
    collection: collection,
    indexName: vectorIndexName,
    textKey: "text",
    embeddingKey: "embedding",
  });
  await vectorStore.addDocuments(allSplits);

  // Verify the stored embeddings
  const verifyDoc = await collection.findOne({
    embedding: { $exists: true, $not: { $size: 0 } },
  });
  if (
    verifyDoc &&
    Array.isArray(verifyDoc.embedding) &&
    verifyDoc.embedding.length > 0
  ) {
    console.log(
      `    ${allSplits.length} chunks stored (${verifyDoc.embedding.length}D embeddings)`,
    );
    console.log(
      `     IMPORTANT: Create Atlas Vector Search index with numDimensions: ${verifyDoc.embedding.length}`,
    );
  } else {
    await collection.deleteMany({});
    throw new Error(" Embeddings are empty! Google API returned no vectors.");
  }
};

const normalizeText = (value) =>
  typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";

const greetingResponses = [
  "Hi! I’m EduReach Bot. How can I help you today?",
  "Hello! Ask me about EduReach courses, fees, admissions, or campus life.",
  "Hey! What would you like to know about EduReach College?",
];
let lastGreetingIndex = -1;

export const isGreeting = (value) =>
  /^(hi|hello|hey|good morning|good afternoon|good evening)[\s!.?,]*$/i.test(
    normalizeText(value),
  );

export const isAcknowledgment = (value) =>
  /^(ok|okay|okay,?\s*done|done|got it|thanks|thank you|thank you so much|bye|goodbye|alright|cool|great)[\s!.?,]*$/i.test(
    normalizeText(value),
  );

const getGreetingResponse = () => {
  lastGreetingIndex = (lastGreetingIndex + 1) % greetingResponses.length;
  return greetingResponses[lastGreetingIndex];
};

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "are",
  "was",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "whose",
  "why",
  "how",
  "can",
  "could",
  "does",
  "did",
  "will",
  "would",
  "should",
  "have",
  "has",
  "had",
  "this",
  "that",
  "these",
  "those",
  "with",
  "from",
  "into",
  "about",
  "your",
  "you",
  "our",
  "not",
  "but",
  "tell",
  "give",
  "please",
]);

const deduplicateDocs = (docs = []) => {
  const uniqueDocs = [];
  const seen = new Set();

  for (const doc of docs) {
    const text = normalizeText(doc?.pageContent);
    if (!text || seen.has(text)) {
      continue;
    }
    seen.add(text);
    uniqueDocs.push({ ...doc, pageContent: text });
  }

  return uniqueDocs;
};

const getRelevantFacts = (question, docs) => {
  const normalizedQuestion = normalizeText(question).toLowerCase();
  const isProgramQuestion =
    /\b(program|programs|course|courses|degree|degrees|branch|branches|speciali[sz]ation)\b/.test(
      normalizedQuestion,
    );
  const questionWords = new Set(
    normalizedQuestion
      .split(/\W+/)
      .filter((word) => word.length > 2 && !STOP_WORDS.has(word)),
  );

  if (questionWords.size === 0) {
    return [];
  }

  const sentenceMatches = [];

  for (const doc of docs) {
    const sentences = doc.pageContent.split(/(?<=[.!?])\s+/);
    for (const sentence of sentences) {
      const normalizedSentence = normalizeText(sentence);
      if (!normalizedSentence) {
        continue;
      }
      const lowered = normalizedSentence.toLowerCase();
      const score = [...questionWords].reduce((total, word) => {
        return total + (lowered.includes(word) ? 1 : 0);
      }, 0);

      if (score > 0) {
        sentenceMatches.push({ sentence: normalizedSentence, score });
      }
    }
  }

  const ranked = sentenceMatches
    .sort((a, b) => b.score - a.score || b.sentence.length - a.sentence.length)
    .filter((entry, index, arr) => {
      return (
        index === 0 ||
        !arr
          .slice(0, index)
          .some(
            (previous) =>
              previous.sentence.toLowerCase() === entry.sentence.toLowerCase(),
          )
      );
    });

  return ranked
    .slice(0, isProgramQuestion ? 8 : 3)
    .map((entry) => entry.sentence);
};

export const buildGroundedAnswer = (question, docs = []) => {
  const uniqueDocs = deduplicateDocs(docs);

  if (!uniqueDocs.length) {
    return "I couldn’t find any relevant information in the knowledge base for that question.";
  }

  const facts = getRelevantFacts(question, uniqueDocs);

  if (!facts.length) {
    return "I couldn’t find any relevant information in the knowledge base for that question.";
  }

  return `Based on the college information, ${facts.join(" ")}`;
};

const isIncompleteAnswer = (answer) =>
  !answer ||
  /(?:programs?|courses?|degrees?|include|includes|such as|following):\s*[*-]?\s*$/i.test(
    answer,
  ) ||
  (answer.length < 40 && !/[.!?]$/.test(answer));

export const getModelCandidates = (
  primaryModel = process.env.GEMINI_MODEL,
  fallbackModel = process.env.GEMINI_FALLBACK_MODEL,
) => [
  ...new Set(
    [
      primaryModel,
      fallbackModel,
      "gemini-3.5-flash-lite",
      "gemini-3.1-flash-lite",
    ]
      .map((model) => (typeof model === "string" ? model.trim() : ""))
      .filter(Boolean),
  ),
];

const extractResponseText = (response) => {
  if (typeof response?.content === "string") {
    return response.content;
  }
  if (Array.isArray(response?.content)) {
    return response.content
      .map((part) => (typeof part === "string" ? part : (part?.text ?? "")))
      .join("");
  }
  return String(response ?? "");
};

const generateWithModelFallback = async (prompt) => {
  const candidates = getModelCandidates();

  for (const modelName of candidates) {
    try {
      const model = new ChatGoogleGenerativeAI({
        apiKey: process.env.GOOGLE_API_KEY,
        model: modelName,
        temperature: 0.2,
        maxOutputTokens: 768,
      });

      const response = await model.invoke([new HumanMessage(prompt)]);
      const finalAnswer = normalizeText(extractResponseText(response));
      if (finalAnswer && !isIncompleteAnswer(finalAnswer)) {
        return finalAnswer;
      }
    } catch (error) {
      console.warn(
        `Gemini model "${modelName}" failed, trying next fallback:`,
        error.message || error,
      );
    }
  }

  return null;
};

export const answerQuestion = async (question) => {
  if (isGreeting(question)) {
    return getGreetingResponse();
  }

  if (isAcknowledgment(question)) {
    return "You're welcome! Let me know if you have any other questions about EduReach College.";
  }

  const vectorStore = await getVectorStore();
  const docs = await vectorStore.similaritySearch(question, 4);
  const uniqueDocs = deduplicateDocs(docs);

  if (!uniqueDocs.length) {
    return "I couldn’t find any relevant information in the knowledge base for that question.";
  }

  const groundedFallback = buildGroundedAnswer(question, uniqueDocs);

  if (!process.env.GOOGLE_API_KEY) {
    return groundedFallback;
  }

  const context = uniqueDocs
    .map((doc) => normalizeText(doc.pageContent))
    .filter(Boolean)
    .join("\n\n");

  const prompt = `You are EduReach's college assistant. Answer the user's question using ONLY the context below. If the answer is not in the context, reply politely that you only have information about EduReach College and cannot find that in the college knowledge base. Keep the answer clear, concise, and avoid repeating the same fact.\n\nQuestion: ${question}\n\nContext:\n${context}`;

  const generatedAnswer = await generateWithModelFallback(prompt);
  return generatedAnswer || groundedFallback;
};
