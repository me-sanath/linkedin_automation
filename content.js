let isScraping = false;
let scrollInterval = null;
let paginationInterval = null;
let extractedProfiles = new Set();
let pageDelay = 5000; // 5 seconds delay between pages (configurable)
let scrollAttempts = 0;
let resumeCheckDone = false; // Flag to prevent multiple resume checks
let floatingLogPanel = null;
let floatingLogEntries = [];
let extractionInProgress = false; // Flag to prevent concurrent extractions
let lastExtractionTime = 0; // Throttle extraction
let storageSavePending = false; // Batch storage saves
const MAX_SCROLL_ATTEMPTS = 5; // Max scrolls before trying next page
const MAX_FLOATING_LOG_ENTRIES = 20; // Keep last 20 entries in floating panel
const EXTRACTION_THROTTLE = 2000; // Minimum 2 seconds between extractions
const STORAGE_SAVE_DELAY = 3000; // Batch storage saves every 3 seconds

// Load extracted profiles from storage to avoid duplicates across refreshes
// Sync with actual leads array to ensure Set matches saved leads
async function loadExtractedProfiles() {
  try {
    // Get both the profile URLs and the actual leads array
    const result = await chrome.storage.local.get(['extractedProfileUrls', 'leads']);
    
    // Sync Set with actual leads array (source of truth)
    if (result.leads && Array.isArray(result.leads)) {
      extractedProfiles.clear();
      result.leads.forEach(lead => {
        const key = lead.linkedinUrl || lead.name;
        if (key) {
          extractedProfiles.add(key);
        }
      });
      
      // Update extractedProfileUrls to match actual leads
      await chrome.storage.local.set({ 
        extractedProfileUrls: Array.from(extractedProfiles) 
      });
    } else if (result.extractedProfileUrls && Array.isArray(result.extractedProfileUrls)) {
      // Fallback: use extractedProfileUrls if leads array doesn't exist
      extractedProfiles = new Set(result.extractedProfileUrls);
    } else {
      // If not found or empty, clear the Set
      extractedProfiles.clear();
    }
  } catch (error) {
    console.error('Error loading extracted profiles:', error);
    extractedProfiles.clear(); // Clear on error
  }
}

// Reload profiles from storage (useful when storage is cleared externally)
async function reloadExtractedProfiles() {
  await loadExtractedProfiles();
  // Get actual leads count from storage
  const result = await chrome.storage.local.get(['leads']);
  const actualLeadsCount = result.leads && Array.isArray(result.leads) ? result.leads.length : 0;
  addFloatingLog('info', `Reloaded extracted profiles. Current count: ${actualLeadsCount} leads (${extractedProfiles.size} tracked)`);
}

// Save extracted profiles to storage (batched to avoid blocking)
let storageSaveTimeout = null;
async function saveExtractedProfiles() {
  // Clear any pending save
  if (storageSaveTimeout) {
    clearTimeout(storageSaveTimeout);
  }
  
  // Batch saves - only save after a delay
  storageSaveTimeout = setTimeout(async () => {
    try {
      if (extractedProfiles.size > 0) {
        await chrome.storage.local.set({ 
          extractedProfileUrls: Array.from(extractedProfiles) 
        });
      }
      storageSavePending = false;
    } catch (error) {
      console.error('Error saving extracted profiles:', error);
      storageSavePending = false;
    }
  }, STORAGE_SAVE_DELAY);
  
  storageSavePending = true;
}

// Check if scraping should resume after page load
async function checkAndResumeScraping() {
  // Prevent multiple resume checks
  if (resumeCheckDone || isScraping) return;
  
  try {
    const result = await chrome.storage.local.get(['isScraping', 'pageDelay']);
    if (result.isScraping && !isScraping) {
      resumeCheckDone = true;
      
      // Scroll to top to ensure we start from the beginning
      window.scrollTo(0, 0);
      const scrollableDiv = document.querySelector('.scaffold-finite-scroll__content');
      if (scrollableDiv) {
        scrollableDiv.scrollTop = 0;
      }
      
      // Wait a bit for page to fully load
      setTimeout(() => {
        if (result.pageDelay) {
          pageDelay = result.pageDelay;
        }
        if (!isScraping) { // Double check before starting
          addFloatingLog('info', 'Scraping resumed after page refresh');
          startScraping();
          chrome.runtime.sendMessage({ 
            type: 'SCRAPING_RESUMED',
            message: 'Scraping resumed after page refresh' 
          });
        }
      }, 3000); // Wait 3 seconds for page to load
    }
  } catch (error) {
    console.error('Error checking scraping state:', error);
  }
}

// Create floating log panel
function createFloatingLogPanel() {
  if (floatingLogPanel) return; // Already exists
  
  const panel = document.createElement('div');
  panel.id = 'linkedin-lead-extractor-log-panel';
  panel.innerHTML = `
    <div class="floating-log-header">
      <span class="floating-log-title">📊 Scraping Log</span>
      <div class="floating-log-controls">
        <button class="floating-log-toggle" title="Minimize/Maximize">−</button>
        <button class="floating-log-clear" title="Clear Log">×</button>
      </div>
    </div>
    <div class="floating-log-content"></div>
  `;
  
  document.body.appendChild(panel);
  floatingLogPanel = panel;
  
  // Make it draggable
  makeDraggable(panel, panel.querySelector('.floating-log-header'));
  
  // Toggle minimize/maximize
  panel.querySelector('.floating-log-toggle').addEventListener('click', () => {
    panel.classList.toggle('minimized');
    const toggleBtn = panel.querySelector('.floating-log-toggle');
    toggleBtn.textContent = panel.classList.contains('minimized') ? '+' : '−';
  });
  
  // Clear log
  panel.querySelector('.floating-log-clear').addEventListener('click', () => {
    floatingLogEntries = [];
    updateFloatingLog();
  });
  
  updateFloatingLog();
}

function makeDraggable(element, handle) {
  let isDragging = false;
  let currentX;
  let currentY;
  let initialX;
  let initialY;
  let xOffset = 0;
  let yOffset = 0;

  handle.addEventListener('mousedown', dragStart);
  document.addEventListener('mousemove', drag);
  document.addEventListener('mouseup', dragEnd);

  function dragStart(e) {
    initialX = e.clientX - xOffset;
    initialY = e.clientY - yOffset;

    if (e.target === handle || handle.contains(e.target)) {
      isDragging = true;
    }
  }

  function drag(e) {
    if (isDragging) {
      e.preventDefault();
      currentX = e.clientX - initialX;
      currentY = e.clientY - initialY;

      xOffset = currentX;
      yOffset = currentY;

      setTranslate(currentX, currentY, element);
    }
  }

  function dragEnd() {
    initialX = currentX;
    initialY = currentY;
    isDragging = false;
  }

  function setTranslate(xPos, yPos, el) {
    el.style.transform = `translate(${xPos}px, ${yPos}px)`;
  }
}

function addFloatingLog(level, message) {
  const timestamp = new Date().toLocaleTimeString();
  floatingLogEntries.unshift({
    timestamp,
    level,
    message
  });
  
  if (floatingLogEntries.length > MAX_FLOATING_LOG_ENTRIES) {
    floatingLogEntries = floatingLogEntries.slice(0, MAX_FLOATING_LOG_ENTRIES);
  }
  
  updateFloatingLog();
  
  // Also send to popup
  chrome.runtime.sendMessage({
    type: 'LOG',
    level,
    message
  });
}

function updateFloatingLog() {
  if (!floatingLogPanel) return;
  
  const content = floatingLogPanel.querySelector('.floating-log-content');
  if (!content) return;
  
  if (floatingLogEntries.length === 0) {
    content.innerHTML = '<div class="floating-log-empty">No activity yet</div>';
    return;
  }
  
  content.innerHTML = floatingLogEntries.map(entry => {
    return `
      <div class="floating-log-entry floating-log-${entry.level}">
        <span class="floating-log-time">${entry.timestamp}</span>
        <span class="floating-log-level">[${entry.level.toUpperCase()}]</span>
        <span class="floating-log-message">${escapeHtml(entry.message)}</span>
      </div>
    `;
  }).join('');
  
  // Auto-scroll to top
  content.scrollTop = 0;
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Add floating log panel styles
function injectFloatingLogStyles() {
  if (document.getElementById('linkedin-lead-extractor-log-styles')) return;
  
  const style = document.createElement('style');
  style.id = 'linkedin-lead-extractor-log-styles';
  style.textContent = `
    #linkedin-lead-extractor-log-panel {
      position: fixed;
      top: 20px;
      left: 20px;
      width: 350px;
      max-height: 400px;
      background: white;
      border-radius: 8px;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.15);
      z-index: 999999;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      flex-direction: column;
      transition: all 0.3s ease;
    }
    
    #linkedin-lead-extractor-log-panel.minimized {
      max-height: 40px;
      overflow: hidden;
    }
    
    #linkedin-lead-extractor-log-panel.minimized .floating-log-content {
      display: none;
    }
    
    .floating-log-header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 10px 12px;
      border-radius: 8px 8px 0 0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      cursor: move;
      user-select: none;
    }
    
    .floating-log-title {
      font-weight: 600;
      font-size: 13px;
    }
    
    .floating-log-controls {
      display: flex;
      gap: 8px;
    }
    
    .floating-log-toggle,
    .floating-log-clear {
      background: rgba(255, 255, 255, 0.2);
      border: none;
      color: white;
      width: 24px;
      height: 24px;
      border-radius: 4px;
      cursor: pointer;
      font-size: 16px;
      line-height: 1;
      display: flex;
      align-items: center;
      justify-content: center;
      transition: background 0.2s;
    }
    
    .floating-log-toggle:hover,
    .floating-log-clear:hover {
      background: rgba(255, 255, 255, 0.3);
    }
    
    .floating-log-content {
      max-height: 360px;
      overflow-y: auto;
      padding: 8px;
      background: #fafafa;
      font-size: 11px;
    }
    
    .floating-log-empty {
      padding: 20px;
      text-align: center;
      color: #999;
      font-style: italic;
    }
    
    .floating-log-entry {
      padding: 6px 8px;
      margin-bottom: 4px;
      border-left: 3px solid #ddd;
      border-radius: 3px;
      background: white;
      display: flex;
      gap: 6px;
      align-items: flex-start;
      word-break: break-word;
    }
    
    .floating-log-entry.floating-log-success {
      border-left-color: #4caf50;
    }
    
    .floating-log-entry.floating-log-error {
      border-left-color: #f44336;
    }
    
    .floating-log-entry.floating-log-warning {
      border-left-color: #ff9800;
    }
    
    .floating-log-entry.floating-log-info {
      border-left-color: #2196f3;
    }
    
    .floating-log-time {
      color: #666;
      font-weight: 600;
      min-width: 60px;
      flex-shrink: 0;
      font-size: 10px;
    }
    
    .floating-log-level {
      color: #999;
      font-weight: 600;
      min-width: 50px;
      flex-shrink: 0;
      font-size: 9px;
    }
    
    .floating-log-message {
      flex: 1;
      color: #333;
      font-size: 11px;
    }
    
    .floating-log-content::-webkit-scrollbar {
      width: 6px;
    }
    
    .floating-log-content::-webkit-scrollbar-track {
      background: #f1f1f1;
    }
    
    .floating-log-content::-webkit-scrollbar-thumb {
      background: #888;
      border-radius: 3px;
    }
    
    .floating-log-content::-webkit-scrollbar-thumb:hover {
      background: #555;
    }
  `;
  document.head.appendChild(style);
}

// Initialize floating log panel on LinkedIn pages
if (window.location.href.includes('linkedin.com')) {
  injectFloatingLogStyles();
  setTimeout(() => {
    createFloatingLogPanel();
  }, 2000);
}

// Initialize on page load
(async () => {
  // Load and sync extracted profiles with actual leads array
  await loadExtractedProfiles();
  
  // Check if we're on a LinkedIn search results page
  if (window.location.href.includes('linkedin.com') && 
      (window.location.href.includes('/search/') || window.location.href.includes('search/results'))) {
    await checkAndResumeScraping();
  }
})();

// Listen for messages from popup
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'START_SCRAPING') {
    if (message.pageDelay) {
      pageDelay = message.pageDelay;
    }
    startScraping();
    sendResponse({ status: 'started' });
  } else if (message.action === 'STOP_SCRAPING') {
    stopScraping();
    sendResponse({ status: 'stopped' });
  } else if (message.action === 'CLEAR_EXTRACTED_PROFILES') {
    // Clear the local Set of extracted profiles
    extractedProfiles.clear();
    saveExtractedProfiles(); // Save empty set to storage
    addFloatingLog('info', 'Extracted profiles cleared. Ready to extract new leads.');
    sendResponse({ status: 'cleared', count: 0 });
  } else if (message.action === 'RELOAD_PROFILES') {
    // Reload profiles from storage
    reloadExtractedProfiles();
    // Get actual leads count
    chrome.storage.local.get(['leads'], (result) => {
      const actualLeadsCount = result.leads && Array.isArray(result.leads) ? result.leads.length : 0;
      sendResponse({ status: 'reloaded', count: actualLeadsCount });
    });
    return true; // Keep channel open for async response
  }
  return true;
});

// Listen for storage changes (in case storage is cleared from popup or elsewhere)
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName === 'local') {
    // If leads array changed, sync the Set with it
    if (changes.leads) {
      loadExtractedProfiles(); // This will sync Set with leads array
    } else if (changes.extractedProfileUrls) {
      // Fallback: reload from extractedProfileUrls
      reloadExtractedProfiles();
    }
  }
});

function startScraping() {
  if (isScraping) return;
  
  isScraping = true;
  resumeCheckDone = true; // Mark that we've started
  scrollAttempts = 0;
  
  // Save scraping state to storage
  chrome.storage.local.set({ 
    isScraping: true,
    pageDelay: pageDelay 
  });
  
  addFloatingLog('info', 'Scraping started');
  chrome.runtime.sendMessage({ type: 'SCRAPING_STARTED' });
  
  // Initial extraction - wait a bit for page to be ready
  setTimeout(() => {
    extractLeads();
  }, 1000);
  
  // Auto-scroll to load more results on current page (slower to avoid blocking)
  scrollInterval = setInterval(() => {
    if (!isScraping) {
      clearInterval(scrollInterval);
      return;
    }
    
    scrollAttempts++;
    
    // Log scroll attempt
    if (scrollAttempts % 3 === 0) {
      addFloatingLog('info', `Scrolling... (${scrollAttempts}/${MAX_SCROLL_ATTEMPTS})`);
    }
    
    // If we've scrolled enough, try to go to next page
    if (scrollAttempts >= MAX_SCROLL_ATTEMPTS) {
      addFloatingLog('info', `Reached max scroll attempts (${MAX_SCROLL_ATTEMPTS}), moving to next page...`);
      scrollAttempts = 0;
      goToNextPage();
      return;
    }
    
    // Extract leads first (throttled)
    extractLeads();
    
    // Scroll after a delay to avoid blocking
    setTimeout(() => {
      const scrollableDiv = document.querySelector('.scaffold-finite-scroll__content');
      if (scrollableDiv) {
        const oldScrollHeight = scrollableDiv.scrollHeight;
        const oldScrollTop = scrollableDiv.scrollTop;
        
        // Scroll down smoothly
        scrollableDiv.scrollTop = scrollableDiv.scrollHeight;
        
        // Check if we've reached the bottom after a delay
        setTimeout(() => {
          const newScrollHeight = scrollableDiv.scrollHeight;
          const newScrollTop = scrollableDiv.scrollTop;
          
          // If scroll position didn't change or no new content loaded, try next page
          if (newScrollHeight === oldScrollHeight && newScrollTop === oldScrollTop) {
            addFloatingLog('info', 'Reached bottom of page, no new content');
            scrollAttempts = MAX_SCROLL_ATTEMPTS;
          } else {
            // Extract leads after new content loads (with delay)
            setTimeout(() => {
              extractLeads();
            }, 2000);
          }
        }, 1500);
      } else {
        // Fallback: scroll window
        const oldScrollY = window.scrollY;
        window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
        
        setTimeout(() => {
          if (window.scrollY === oldScrollY) {
            // Reached bottom
            scrollAttempts = MAX_SCROLL_ATTEMPTS;
          } else {
            setTimeout(() => extractLeads(), 2000);
          }
        }, 1500);
      }
    }, 500);
  }, 4000); // Increased interval to 4 seconds to reduce load
  
  // Also check for pagination periodically (less frequently now)
  paginationInterval = setInterval(() => {
    if (!isScraping) {
      clearInterval(paginationInterval);
      return;
    }
    // Check if we should move to next page
    checkAndGoToNextPage();
  }, 15000); // Check every 15 seconds
}

function stopScraping() {
  isScraping = false;
  resumeCheckDone = false; // Reset flag so it can resume if page refreshes
  if (scrollInterval) {
    clearInterval(scrollInterval);
    scrollInterval = null;
  }
  if (paginationInterval) {
    clearInterval(paginationInterval);
    paginationInterval = null;
  }
  
  addFloatingLog('warning', 'Scraping stopped');
  
  // Clear scraping state from storage
  chrome.storage.local.set({ isScraping: false });
  
  chrome.runtime.sendMessage({ type: 'SCRAPING_STOPPED' });
}

function goToNextPage() {
  const nextButton = findNextButton();
  if (nextButton && !nextButton.disabled && !nextButton.classList.contains('artdeco-button--disabled')) {
    addFloatingLog('info', 'Moving to next page...');
    chrome.runtime.sendMessage({ 
      type: 'PAGE_CHANGING',
      message: 'Moving to next page...' 
    });
    
    // Scroll to top first to ensure button is visible
    window.scrollTo(0, 0);
    
    // Small delay before clicking
    setTimeout(() => {
      // Click the next button
      nextButton.click();
      scrollAttempts = 0;
      
      // Wait for page to load, then extract
      setTimeout(() => {
        addFloatingLog('info', 'New page loaded, starting extraction...');
        extractLeads();
        // Start scrolling on new page
        const scrollableDiv = document.querySelector('.scaffold-finite-scroll__content');
        if (scrollableDiv) {
          scrollableDiv.scrollTop = 0; // Start from top
        }
      }, pageDelay);
    }, 1000);
  } else {
    addFloatingLog('warning', 'No more pages available. Scraping complete!');
    chrome.runtime.sendMessage({ 
      type: 'PAGE_CHANGING',
      message: 'No more pages available. Scraping complete!' 
    });
    stopScraping();
  }
}

function checkAndGoToNextPage() {
  // Check if we're at the bottom and should go to next page
  const scrollableDiv = document.querySelector('.scaffold-finite-scroll__content');
  if (scrollableDiv) {
    const isAtBottom = scrollableDiv.scrollHeight - scrollableDiv.scrollTop <= scrollableDiv.clientHeight + 100;
    if (isAtBottom) {
      setTimeout(() => {
        goToNextPage();
      }, 2000);
    }
  }
}

function findNextButton() {
  // Try multiple selectors for the "Next" button
  const nextButtonSelectors = [
    'button[aria-label*="Next"]',
    'button[aria-label*="next"]',
    'button.artdeco-pagination__button--next',
    'button[data-test-pagination-page-btn="next"]',
    'a[aria-label*="Next"]',
    'a[aria-label*="next"]',
    '.artdeco-pagination button:last-child',
    'button:contains("Next")',
    '[data-test-pagination-page-btn="next"]'
  ];
  
  for (const selector of nextButtonSelectors) {
    const button = document.querySelector(selector);
    if (button && button.textContent.toLowerCase().includes('next')) {
      return button;
    }
  }
  
  // Try to find by text content
  const buttons = document.querySelectorAll('button, a');
  for (const btn of buttons) {
    const text = btn.textContent.toLowerCase().trim();
    if ((text === 'next' || text.includes('next')) && 
        !btn.disabled && 
        !btn.classList.contains('artdeco-button--disabled')) {
      return btn;
    }
  }
  
  return null;
}

function extractLeads() {
  // Prevent concurrent extractions
  if (extractionInProgress) {
    return;
  }
  
  // Throttle extractions
  const now = Date.now();
  if (now - lastExtractionTime < EXTRACTION_THROTTLE) {
    return;
  }
  
  // Wait for page to be ready
  if (!document.querySelector('body')) return;
  
  extractionInProgress = true;
  lastExtractionTime = now;
  
  // Use requestIdleCallback or setTimeout to avoid blocking
  const extractAsync = () => {
    try {
      // Different selectors for different LinkedIn page types
      let profileCards = [];
      
      // Try multiple selectors for search results (LinkedIn changes these frequently)
      const selectors = [
        '.reusable-search__result-container',
        '.entity-result__item',
        '.search-result__wrapper',
        '.search-result',
        '[data-chameleon-result-urn]',
        '.search-results__list .search-result',
        '.search-results-container .search-result',
        'li.reusable-search__result-container',
        'div[data-view-name="search-result"]',
        '.entity-result',
        '.search-result__info',
        'li[class*="reusable-search"]',
        'div[class*="entity-result"]',
        'div[class*="search-result"]'
      ];
      
      // Try all selectors and combine results (limit to avoid too many queries)
      const allCards = new Set();
      for (let i = 0; i < Math.min(selectors.length, 5); i++) {
        try {
          const cards = document.querySelectorAll(selectors[i]);
          if (cards.length > 0) {
            cards.forEach(card => {
              // Only add if it contains a profile link
              if (card.querySelector('a[href*="/in/"]')) {
                allCards.add(card);
              }
            });
            // If we found cards with this selector, use it and break
            if (allCards.size > 0) break;
          }
        } catch (e) {
          // Continue if selector fails
        }
      }
      
      profileCards = Array.from(allCards);
      
      if (profileCards.length === 0) {
        extractionInProgress = false;
        return;
      }

      let newLeadsCount = 0;
      let skippedCount = 0;
      const leadsToSave = [];
      
      // Process cards in batches to avoid blocking
      const processBatch = (startIndex) => {
        const batchSize = 10; // Process 10 at a time
        const endIndex = Math.min(startIndex + batchSize, profileCards.length);
        
        for (let i = startIndex; i < endIndex; i++) {
          try {
            const card = profileCards[i];
            const lead = extractLeadData(card);
            if (lead && (lead.linkedinUrl || lead.name)) {
              const key = lead.linkedinUrl || lead.name;
              if (!extractedProfiles.has(key)) {
                extractedProfiles.add(key);
                newLeadsCount++;
                leadsToSave.push(lead);
                
                // Send message (non-blocking)
                chrome.runtime.sendMessage({
                  type: 'LEAD_EXTRACTED',
                  data: lead
                }).catch(() => {}); // Ignore errors
              } else {
                skippedCount++;
              }
            }
          } catch (error) {
            console.error('Error extracting lead:', error);
          }
        }
        
        // If more to process, continue in next tick
        if (endIndex < profileCards.length) {
          setTimeout(() => processBatch(endIndex), 50);
        } else {
          // All done
          if (newLeadsCount > 0) {
            saveExtractedProfiles(); // Batch save
            
            // Get actual leads count from storage
            chrome.storage.local.get(['leads'], (result) => {
              const actualLeadsCount = result.leads && Array.isArray(result.leads) ? result.leads.length : 0;
              addFloatingLog('info', `Extracted: ${newLeadsCount} new, ${skippedCount} duplicates. Total leads: ${actualLeadsCount}`);
            });
          } else if (skippedCount > 0) {
            addFloatingLog('info', `All ${skippedCount} profiles already extracted`);
          }
          extractionInProgress = false;
        }
      };
      
      // Start processing
      processBatch(0);
      
    } catch (error) {
      console.error('Error in extractLeads:', error);
      extractionInProgress = false;
    }
  };
  
  // Use requestIdleCallback if available, otherwise setTimeout
  if (window.requestIdleCallback) {
    requestIdleCallback(extractAsync, { timeout: 1000 });
  } else {
    setTimeout(extractAsync, 0);
  }
}

function extractLeadData(card) {
  const lead = {};

  // Filter out status messages and invalid text
  const invalidNamePatterns = [
    /^status is/i,
    /^online$/i,
    /^offline$/i,
    /^away$/i,
    /^busy$/i,
    /^available$/i,
    /^connect$/i,
    /^message$/i,
    /^follow$/i,
    /^\d+\s*(connections?|followers?)/i
  ];

  // Extract name - try multiple selectors
  const nameSelectors = [
    '.entity-result__title-text a',
    '.entity-result__title a',
    '.search-result__result-link',
    '[data-control-name="search_srp_result"]',
    'a[href*="/in/"]',
    '.search-result__info a',
    'h3 a',
    '.base-search-card__title a',
    'span[dir="ltr"] a[href*="/in/"]',
    '.entity-result__title-text span[aria-hidden="true"]'
  ];
  
  let nameElement = null;
  for (const selector of nameSelectors) {
    const elements = card.querySelectorAll(selector);
    for (const el of elements) {
      const text = el.textContent.trim();
      // Skip if it's a status message or invalid
      if (text && !invalidNamePatterns.some(pattern => pattern.test(text)) && text.length > 2) {
        nameElement = el;
        break;
      }
    }
    if (nameElement) break;
  }
  
  // If no name found, try getting from the link directly
  if (!nameElement) {
    const profileLink = card.querySelector('a[href*="/in/"]');
    if (profileLink) {
      // Try to get name from span inside the link
      const nameSpan = profileLink.querySelector('span[aria-hidden="true"], span:not([class*="icon"])');
      if (nameSpan) {
        const text = nameSpan.textContent.trim();
        if (text && !invalidNamePatterns.some(pattern => pattern.test(text)) && text.length > 2) {
          nameElement = profileLink;
        }
      }
    }
  }
  
  if (nameElement) {
    let nameText = nameElement.textContent.trim();
    
    // Get text from inner spans if available (more reliable)
    const innerSpan = nameElement.querySelector('span[aria-hidden="true"]');
    if (innerSpan) {
      nameText = innerSpan.textContent.trim();
    }
    
    // Clean up the name - remove status messages and invalid patterns
    nameText = nameText.split('\n')[0].trim();
    nameText = nameText.replace(/^(status is|online|offline|away|busy|available)\s+/i, '').trim();
    
    // Validate name - should be at least 2 words or a single capitalized word
    if (nameText && 
        nameText.length > 2 && 
        !invalidNamePatterns.some(pattern => pattern.test(nameText)) &&
        (nameText.split(/\s+/).length >= 2 || /^[A-Z][a-z]+$/.test(nameText))) {
      lead.name = nameText;
    }
    
    // Extract LinkedIn URL
    const href = nameElement.getAttribute('href') || nameElement.closest('a')?.getAttribute('href');
    if (href) {
      // Clean URL - remove query parameters for cleaner URLs
      const cleanHref = href.split('?')[0];
      lead.linkedinUrl = cleanHref.startsWith('http') ? cleanHref : `https://www.linkedin.com${cleanHref}`;
      
      // If we have URL but no name, try to extract from URL
      if (!lead.name && cleanHref.includes('/in/')) {
        const urlMatch = cleanHref.match(/\/in\/([^\/]+)/);
        if (urlMatch) {
          // Convert URL slug to readable name (basic attempt)
          const slug = urlMatch[1].replace(/-/g, ' ');
          lead.name = slug.split(' ').map(word => 
            word.charAt(0).toUpperCase() + word.slice(1)
          ).join(' ');
        }
      }
    }
  }

  // Extract title/headline - try multiple selectors
  // LinkedIn structure: Name -> Title (primary subtitle) -> Company/Location (secondary/tertiary)
  // Priority: Use div with classes "t-black t-normal" for title
  const titleSelectors = [
    '.t-black.t-normal', // Primary selector as specified
    'div.t-black.t-normal', // More specific
    '.entity-result__primary-subtitle',
    '.entity-result__primary-subtitle-tappable',
    '.entity-result__summary',
    '.search-result__snippets',
    '.base-search-card__subtitle',
    '.search-result__info .search-result__snippets',
    '[data-control-name="search_srp_result"] .search-result__snippets',
    '.entity-result__summary-line',
    '.t-14.t-black--light.t-normal'
  ];
  
  for (const selector of titleSelectors) {
    const titleElement = card.querySelector(selector);
    if (titleElement) {
      // For t-black.t-normal, get text directly from the div or its spans
      let text = '';
      
      // Try to get text from span[aria-hidden="true"] first (more reliable)
      const hiddenSpans = titleElement.querySelectorAll('span[aria-hidden="true"]');
      
      if (hiddenSpans.length > 0) {
        // Combine all hidden spans, but skip empty ones
        text = Array.from(hiddenSpans)
          .map(s => s.textContent.trim())
          .filter(t => t.length > 0)
          .join(' ')
          .trim();
      }
      
      // If no text from hidden spans, try direct text content
      if (!text) {
        text = titleElement.textContent.trim();
      }
      
      // Clean up text - remove extra whitespace and newlines
      text = text.replace(/\s+/g, ' ').trim();
      
      // Skip if it looks like a status, connection count, or location
      if (text && 
          text.length > 3 && 
          !invalidNamePatterns.some(pattern => pattern.test(text)) &&
          !text.match(/^\d+\s*(connections?|followers?|km|miles?)/i) &&
          !text.match(/^[A-Z][a-z]+,\s*[A-Z][a-z]+/) && // Not a location pattern
          !text.match(/^\d+\s*(st|nd|rd|th)\s+connection/i) &&
          !text.match(/^(connect|message|follow|more)$/i)) { // Not button text
        lead.title = text;
        break;
      }
    }
  }
  
  // If title not found, try to extract from all spans in the subtitle area
  if (!lead.title) {
    const subtitleArea = card.querySelector('.entity-result__primary-subtitle, .entity-result__summary, .entity-result__primary-subtitle-tappable, [class*="primary-subtitle"]');
    if (subtitleArea) {
      // Get all text nodes and spans
      const spans = subtitleArea.querySelectorAll('span[aria-hidden="true"]');
      for (const span of spans) {
        const text = span.textContent.trim().replace(/\s+/g, ' ');
        // Skip if it's a number, connection count, or looks like location
        if (text && 
            text.length > 3 && 
            !text.match(/^\d+/) &&
            !text.match(/^\d+\s*(connections?|followers?)/i) &&
            !text.match(/^[A-Z][a-z]+,\s*[A-Z][a-z]+/) &&
            !text.match(/^\d+\s*(km|miles?)/i) &&
            !text.match(/^(connect|message|follow|more)$/i)) {
          lead.title = text;
          break;
        }
      }
      
      // If still no title, try direct text content (but filter out connection counts)
      if (!lead.title) {
        const directText = subtitleArea.textContent.trim().replace(/\s+/g, ' ');
        // Remove connection count patterns
        const cleanedText = directText.replace(/\d+\s*(connections?|followers?)/gi, '').trim();
        if (cleanedText && cleanedText.length > 3 && !cleanedText.match(/^\d+/)) {
          lead.title = cleanedText;
        }
      }
    }
  }
  
  // Last resort: look for any text that appears between name and location/company
  if (!lead.title) {
    // Find the name element's parent and look for next sibling with text
    const nameParent = nameElement?.closest('.entity-result__content, .search-result__info');
    if (nameParent) {
      const allTextElements = nameParent.querySelectorAll('span[aria-hidden="true"], div[class*="subtitle"]');
      for (const el of allTextElements) {
        const text = el.textContent.trim().replace(/\s+/g, ' ');
        const elClass = el.className || '';
        // Check if it's likely a title (not name, not location, not button)
        if (text && 
            text.length > 3 &&
            !elClass.includes('title-text') && // Not the name
            !elClass.includes('tertiary') && // Not location
            !elClass.includes('insights') && // Not metadata
            !text.match(/^\d+/) &&
            !text.match(/^\d+\s*(connections?|followers?)/i) &&
            !text.match(/^[A-Z][a-z]+,\s*[A-Z][a-z]+/) &&
            !text.match(/^(connect|message|follow|more)$/i)) {
          lead.title = text;
          break;
        }
      }
    }
  }

  // Extract company - try multiple selectors
  const companySelectors = [
    '.entity-result__secondary-subtitle',
    '.entity-result__subtitle',
    '.search-result__subtitle',
    '.base-search-card__metadata',
    '.search-result__info .search-result__subtitle',
    'a[href*="/company/"]',
    '.entity-result__insights',
    '.entity-result__secondary-subtitle span[aria-hidden="true"]'
  ];
  
  for (const selector of companySelectors) {
    const companyElement = card.querySelector(selector);
    if (companyElement) {
      let text = companyElement.textContent.trim();
      // If it's a link, prefer the link text
      if (companyElement.tagName === 'A') {
        text = companyElement.textContent.trim();
      } else {
        // Try to get text from spans inside
        const span = companyElement.querySelector('span[aria-hidden="true"]');
        if (span) {
          text = span.textContent.trim();
        }
      }
      
      // Skip if it looks like a location, connection count, or other metadata
      if (text && 
          !text.match(/^\d+\s*(connections?|followers?)/i) &&
          !text.match(/^[A-Z][a-z]+,\s*[A-Z][a-z]+/) && // Looks like location
          text.length > 2) {
        lead.company = text;
        break;
      }
    }
  }
  
  // Also try to extract company from title if it contains "at"
  if (!lead.company && lead.title) {
    const atMatch = lead.title.match(/\bat\s+(.+)$/i);
    if (atMatch) {
      lead.company = atMatch[1].trim();
    }
  }

  // Extract location - try multiple selectors
  // Location is usually in tertiary-subtitle or insights, after title and company
  // Priority: Use div with classes "t-14 t-normal" for location
  const locationSelectors = [
    '.t-14.t-normal', // Primary selector as specified
    'div.t-14.t-normal', // More specific
    '.entity-result__tertiary-subtitle',
    '.entity-result__insights',
    '.search-result__meta',
    '.base-search-card__metadata-item',
    '.search-result__info .search-result__meta',
    '.entity-result__tertiary-subtitle-tappable'
  ];
  
  for (const selector of locationSelectors) {
    const locationElement = card.querySelector(selector);
    if (locationElement) {
      // For t-14.t-normal, get text directly from the div or its spans
      let text = '';
      
      // Try to get text from span[aria-hidden="true"] first
      const hiddenSpan = locationElement.querySelector('span[aria-hidden="true"]');
      if (hiddenSpan) {
        text = hiddenSpan.textContent.trim();
      } else {
        text = locationElement.textContent.trim();
      }
      
      // Clean up text
      text = text.replace(/\s+/g, ' ').trim();
      
      // For t-14.t-normal selector, be less strict about validation since it's the specified selector
      if (selector.includes('t-14.t-normal')) {
        // Accept any non-empty text that's not a connection count
        if (text && 
            text.length > 1 &&
            !text.match(/^\d+\s*(connections?|followers?)/i) &&
            !text.match(/^\d+\s*(st|nd|rd|th)\s+connection/i) &&
            !text.match(/^(connect|message|follow|more)$/i)) {
          lead.location = text;
          break;
        }
      } else {
        // For other selectors, use stricter validation
        // Check if it looks like a location
        // Location patterns: "City, State", "City, Country", single city name, or contains location keywords
        if (text && 
            text.length > 1 &&
            !text.match(/^\d+\s*(connections?|followers?)/i) &&
            !text.match(/^\d+\s*(st|nd|rd|th)\s+connection/i) &&
            (text.includes(',') || // Contains comma (likely location)
             text.match(/^[A-Z][a-z]+(\s+[A-Z][a-z]+)*$/) || // Capitalized words (city name)
             text.match(/\b(city|state|country|area|region|location|km|miles?|away|from)\b/i) || // Location keywords
             text.match(/^\d+\s*(km|miles?)\s*(away|from)/i))) { // Distance
          lead.location = text;
          break;
        }
      }
    }
  }
  
  // If location not found, try looking in all spans after the title
  if (!lead.location) {
    // Get the card structure and find spans that might contain location
    const allSpans = card.querySelectorAll('span[aria-hidden="true"]');
    for (const span of allSpans) {
      const text = span.textContent.trim().replace(/\s+/g, ' ');
      const parentClass = span.parentElement?.className || '';
      
      // Skip if it's in title or name area
      if (parentClass.includes('title') || parentClass.includes('name') || parentClass.includes('primary-subtitle')) {
        continue;
      }
      
      // Check if it looks like location
      if (text && 
          text.length > 1 &&
          !text.match(/^\d+\s*(connections?|followers?)/i) &&
          (text.includes(',') || 
           text.match(/^[A-Z][a-z]+(\s+[A-Z][a-z]+)*$/) ||
           (parentClass.includes('tertiary') || parentClass.includes('insights') || parentClass.includes('meta')))) {
        // Additional validation: not a button text
        if (!span.closest('button') && !text.match(/^(connect|message|follow|more)$/i)) {
          lead.location = text;
          break;
        }
      }
    }
  }
  
  // Last resort: check if location is in the insights or metadata area
  if (!lead.location) {
    const insightsArea = card.querySelector('.entity-result__insights, .entity-result__metadata');
    if (insightsArea) {
      const text = insightsArea.textContent.trim().replace(/\s+/g, ' ');
      // Filter out connection counts and keep location-like text
      if (text && 
          !text.match(/^\d+\s*(connections?|followers?)/i) &&
          (text.includes(',') || text.match(/^[A-Z][a-z]+/))) {
        lead.location = text;
      }
    }
  }

  // Extract profile image - try multiple selectors
  const imageSelectors = [
    'img[data-delayed-url]',
    'img[src*="media.licdn.com"]',
    'img[src*="profile"]',
    '.entity-result__image img',
    '.search-result__image img',
    '.base-search-card__image img',
    'img.presence-entity__image'
  ];
  
  for (const selector of imageSelectors) {
    const imageElement = card.querySelector(selector);
    if (imageElement) {
      lead.profileImage = imageElement.getAttribute('data-delayed-url') || 
                         imageElement.getAttribute('src') || 
                         imageElement.getAttribute('data-ghost-url') || '';
      if (lead.profileImage) break;
    }
  }

  // Try to extract company info from links
  const companyLink = card.querySelector('a[href*="/company/"]');
  if (companyLink && !lead.company) {
    lead.company = companyLink.textContent.trim();
  }

  // Extract from structured data if available
  const structuredData = card.querySelector('[data-chameleon-result-urn]');
  if (structuredData) {
    const urn = structuredData.getAttribute('data-chameleon-result-urn');
    if (urn && !lead.linkedinUrl) {
      // Try to construct URL from URN
      const match = urn.match(/urn:li:fs_miniProfile:([A-Za-z0-9_-]+)/);
      if (match) {
        lead.linkedinUrl = `https://www.linkedin.com/in/${match[1]}/`;
      }
    }
  }

  // Only return if we have at least a name or LinkedIn URL
  if (lead.name || lead.linkedinUrl) {
    return lead;
  }

  return null;
}

// MutationObserver to catch dynamically loaded content (throttled)
let mutationTimeout = null;
const observer = new MutationObserver(() => {
  if (isScraping && !extractionInProgress) {
    // Throttle mutation observer triggers
    if (mutationTimeout) {
      clearTimeout(mutationTimeout);
    }
    mutationTimeout = setTimeout(() => {
      extractLeads();
    }, 3000); // Only extract after 3 seconds of no mutations
  }
});

// Start observing when page loads (with limited scope to reduce overhead)
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    // Only observe the main content area, not the entire body
    const mainContent = document.querySelector('.scaffold-finite-scroll__content, main, [role="main"]') || document.body;
    observer.observe(mainContent, {
      childList: true,
      subtree: false // Only direct children, not deep subtree
    });
  });
} else {
  const mainContent = document.querySelector('.scaffold-finite-scroll__content, main, [role="main"]') || document.body;
  observer.observe(mainContent, {
    childList: true,
    subtree: false // Only direct children, not deep subtree
  });
}

// Listen for page load/refresh to resume scraping
window.addEventListener('load', () => {
  if (window.location.href.includes('linkedin.com') && 
      (window.location.href.includes('/search/') || window.location.href.includes('search/results'))) {
    setTimeout(() => {
      checkAndResumeScraping();
    }, 2000);
  }
});

