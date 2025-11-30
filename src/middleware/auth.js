const jwt = require('jsonwebtoken');
const { PrismaClient } = require('@prisma/client');

const prisma = new PrismaClient();

// Middleware to authenticate JWT tokens
const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'No token provided or invalid format'
      });
    }
    
    const token = authHeader.substring(7); // Remove 'Bearer ' prefix
    
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    
    // Get tenant information
    const tenant = await prisma.tenant.findUnique({
      where: { id: decoded.tenantId }
    });
    
    if (!tenant || !tenant.isActive) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid tenant or tenant is inactive'
      });
    }
    
    // Add tenant info to request object
    req.tenant = tenant;
    req.user = {
      tenantId: decoded.tenantId,
      email: decoded.email
    };
    
    next();
  } catch (error) {
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid token'
      });
    }
    
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Token expired'
      });
    }
    
    console.error('Authentication error:', error);
    return res.status(500).json({
      error: 'Internal server error',
      message: 'Authentication failed'
    });
  }
};

// Middleware to ensure tenant isolation
const ensureTenantAccess = (req, res, next) => {
  const { tenantId } = req.params;
  
  if (tenantId && tenantId !== req.user.tenantId) {
    return res.status(403).json({
      error: 'Forbidden',
      message: 'Access denied to this tenant\'s data'
    });
  }
  
  next();
};

// Middleware for basic API key authentication (for webhooks)
const authenticateApiKey = async (req, res, next) => {
  try {
    const apiKey = req.headers['x-api-key'];
    
    if (!apiKey) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'API key required'
      });
    }
    
    // Find tenant by API key (you might want to hash API keys in production)
    const tenant = await prisma.tenant.findFirst({
      where: {
        shopifyApiKey: apiKey,
        isActive: true
      }
    });
    
    if (!tenant) {
      return res.status(401).json({
        error: 'Unauthorized',
        message: 'Invalid API key'
      });
    }
    
    req.tenant = tenant;
    next();
  } catch (error) {
    console.error('API key authentication error:', error);
    return res.status(500).json({
      error: 'Internal server error',
      message: 'Authentication failed'
    });
  }
};

module.exports = {
  authenticate,
  ensureTenantAccess,
  authenticateApiKey
};