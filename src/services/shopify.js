const axios = require('axios');

class ShopifyService {
  constructor(shopUrl, accessToken, apiVersion = '2023-10') {
    this.shopUrl = shopUrl.replace(/\/$/, ''); // Remove trailing slash
    this.accessToken = accessToken;
    this.apiVersion = apiVersion;
    this.baseUrl = `${this.shopUrl}/admin/api/${this.apiVersion}`;
    
    this.client = axios.create({
      baseURL: this.baseUrl,
      headers: {
        'X-Shopify-Access-Token': this.accessToken,
        'Content-Type': 'application/json'
      },
      timeout: 30000
    });
  }
  
  // Customers
  async getCustomers(limit = 250, sinceId = null) {
    try {
      const params = { limit };
      if (sinceId) params.since_id = sinceId;
      
      const response = await this.client.get('/customers.json', { params });
      return response.data.customers;
    } catch (error) {
      throw this.handleError(error, 'Failed to fetch customers');
    }
  }
  
  async getCustomer(customerId) {
    try {
      const response = await this.client.get(`/customers/${customerId}.json`);
      return response.data.customer;
    } catch (error) {
      throw this.handleError(error, 'Failed to fetch customer');
    }
  }
  
  // Products
  async getProducts(limit = 250, sinceId = null) {
    try {
      const params = { limit };
      if (sinceId) params.since_id = sinceId;
      
      const response = await this.client.get('/products.json', { params });
      return response.data.products;
    } catch (error) {
      throw this.handleError(error, 'Failed to fetch products');
    }
  }
  
  async getProduct(productId) {
    try {
      const response = await this.client.get(`/products/${productId}.json`);
      return response.data.product;
    } catch (error) {
      throw this.handleError(error, 'Failed to fetch product');
    }
  }
  
  // Orders
  async getOrders(limit = 250, sinceId = null, status = 'any') {
    try {
      const params = { limit, status };
      if (sinceId) params.since_id = sinceId;
      
      const response = await this.client.get('/orders.json', { params });
      return response.data.orders;
    } catch (error) {
      throw this.handleError(error, 'Failed to fetch orders');
    }
  }
  
  async getOrder(orderId) {
    try {
      const response = await this.client.get(`/orders/${orderId}.json`);
      return response.data.order;
    } catch (error) {
      throw this.handleError(error, 'Failed to fetch order');
    }
  }
  
  // Webhooks
  async createWebhook(topic, address, format = 'json') {
    try {
      const webhook = {
        webhook: {
          topic,
          address,
          format
        }
      };
      
      const response = await this.client.post('/webhooks.json', webhook);
      return response.data.webhook;
    } catch (error) {
      throw this.handleError(error, 'Failed to create webhook');
    }
  }
  
  async getWebhooks() {
    try {
      const response = await this.client.get('/webhooks.json');
      return response.data.webhooks;
    } catch (error) {
      throw this.handleError(error, 'Failed to fetch webhooks');
    }
  }
  
  async deleteWebhook(webhookId) {
    try {
      await this.client.delete(`/webhooks/${webhookId}.json`);
      return true;
    } catch (error) {
      throw this.handleError(error, 'Failed to delete webhook');
    }
  }
  
  // Shop information
  async getShop() {
    try {
      const response = await this.client.get('/shop.json');
      return response.data.shop;
    } catch (error) {
      throw this.handleError(error, 'Failed to fetch shop information');
    }
  }
  
  // GraphQL query support
  async graphql(query, variables = {}) {
    try {
      const response = await this.client.post('/graphql.json', {
        query,
        variables
      });
      
      if (response.data.errors) {
        throw new Error(`GraphQL errors: ${JSON.stringify(response.data.errors)}`);
      }
      
      return response.data.data;
    } catch (error) {
      throw this.handleError(error, 'GraphQL query failed');
    }
  }
  
  // Utility method for paginated fetching
  async fetchAllPages(fetchMethod, ...args) {
    const allData = [];
    let sinceId = null;
    let hasMore = true;
    
    while (hasMore) {
      const data = await fetchMethod.call(this, ...args, sinceId);
      
      if (data.length === 0) {
        hasMore = false;
      } else {
        allData.push(...data);
        sinceId = data[data.length - 1].id;
        
        // If we got less than the limit, we're done
        const limit = args[0] || 250;
        if (data.length < limit) {
          hasMore = false;
        }
      }
      
      // Add a small delay to respect rate limits
      await this.sleep(500);
    }
    
    return allData;
  }
  
  // Rate limit handling
  async sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
  
  // Error handling
  handleError(error, message) {
    console.error(`Shopify API Error: ${message}`, error.response?.data || error.message);
    
    if (error.response) {
      const { status, data } = error.response;
      
      if (status === 429) {
        throw new Error('Rate limit exceeded. Please try again later.');
      }
      
      if (status === 401) {
        throw new Error('Unauthorized. Please check your Shopify credentials.');
      }
      
      if (status === 403) {
        throw new Error('Forbidden. Your app does not have the required permissions.');
      }
      
      if (status === 404) {
        throw new Error('Resource not found.');
      }
      
      throw new Error(`${message}: ${data?.errors || data?.error || error.message}`);
    }
    
    throw new Error(`${message}: ${error.message}`);
  }
  
  // Verify webhook signature
  static verifyWebhook(rawBody, signature, secret) {
    const crypto = require('crypto');
    const calculatedSignature = crypto
      .createHmac('sha256', secret)
      .update(rawBody)
      .digest('base64');
    
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(calculatedSignature)
    );
  }
}

module.exports = ShopifyService;