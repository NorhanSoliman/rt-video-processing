import * as THREE from "three";

// Vertex Shader: Handles the positions of the vertices
export const vertexShader = `
// Matrices provided by Three.js
uniform mat4 modelViewMatrix;
uniform mat4 projectionMatrix;

precision highp float;

// Vertex position attribute
in vec3 position;

void main() {
  // Calculate final vertex position on screen
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

// -----------
// 1. Gaussian Filter
// -----------
// The 2D Gaussian formula is: G(x,y) = (1 / 2πσ²) * e^(-(x² + y²) / 2σ²)
// - x, y: distance from center pixel
// - σ (sigma): controls the "spread" of the blur (larger = more blur)

export const fragmentShaderGaussian = `
precision highp float;

uniform sampler2D imageTexture; //the input video frame
uniform int kernelSize; //size of the blur kernel - must be odd
uniform float sigma; // sigma controls blur strength

out vec4 out_FragColor;

void main(void){
  // calculate the radius from the kernel size
  // kernelSize = 2*radius + 1 so radius = (kernelSize - 1)/2
  int radius = (kernelSize - 1)/2;

  vec3 sum = vec3(0.0); //accumulator for weighted color sum
  float weightSum = 0.0; //accumulator for weight normalization

  //get the current pixel's position
  ivec2 pixelCoord = ivec2(gl_FragCoord.xy);

  // loop through the kernel neighborhood
  // we go from -radius to +radius in both x and y directions
  for(int dy=-10; dy<=10;dy++){//constant loop bound for GPU compatability
    if (dy<-radius || dy > radius) continue; //skip if outside our actual radius

    for(int dx=-10; dx<=10;dx++){ 
      if (dx<-radius || dx > radius) continue;

      //calculate the gaussian weight for this offset
      // weight = e^(-(dx² + dy²) / (2σ²))
      float distance_squared = float(dx*dx + dy*dy);
      float weight = exp(-distance_squared / (2.0*sigma*sigma));
      
      // read the pixel at offset (dx,dy) from current position
      ivec2 sampleCoord = pixelCoord + ivec2(dx, dy);
      vec4 sampleColor = texelFetch(imageTexture, sampleCoord, 0);

      // add this pixel's contribution
      sum += sampleColor.rgb * weight;
      weightSum += weight;
      }
  }

  // normalize by dividing by the total weight
  vec3 result = sum / weightSum;

  out_FragColor = vec4(result,1.0);
}
`

// --------
// 2. Laplacian filter
// --------
// We use a fixed 3x3 kernel. The "8-connected" version looks at all 8 neighbors:
//   [ 1   1   1 ]
//   [ 1  -8   1 ]
//   [ 1   1   1 ]
//  --> flat areas (all neighbors same color) = 0 (no edge)
// --> edges (brightness change) = large values
//--------------
export const fragmentShaderLaplacian = `
precision highp float;

uniform sampler2D imageTexture; 
uniform bool displayNorm; //true = show grayscale norm, false = show rgb with abs()

out vec4 out_FragColor;

void main(void){
  ivec2 pixelCoord = ivec2(gl_FragCoord.xy);

  // the 8-connected laplacian kernel (reading left to right, top to bottom)
  float kernel[9] = float[9](
    1.0,  1.0,  1.0,
    1.0, -8.0,  1.0,
    1.0,  1.0,  1.0
  );

  vec3 laplacian = vec3(0.0); // store laplacian result for rgb

  int kernelIndex = 0;

  //loop through 3*3 neighborhood
  for(int dy=-1; dy<=1;dy++){
    for(int dx=-1; dx<=1;dx++) {
      // get the pixel at this offset
      ivec2 sampleCoord = pixelCoord + ivec2(dx,dy);
      vec4 sampleColor = texelFetch(imageTexture, sampleCoord, 0);


      //multiply by the kernel weight and add to accumulator
      laplacian += sampleColor.rgb * kernel[kernelIndex];
      kernelIndex++;
    }
  }

  // map the values between 0,1 for display

  if (displayNorm){
  // norm mode: calculate the euclidean length of the rgb vector
    float norm = length(laplacian);
    out_FragColor = vec4(vec3(norm), 1.0);
  } else{
    vec3 result = abs(laplacian);
    out_FragColor = vec4(result, 1.0);
  }  
}

`

// --------------
// 3. separable gaussian
// -----------------------
// Instead of: k×k lookups per pixel
// We do: k lookups (horizontal) + k lookups (vertical) = 2k total
// For a 7x7 kernel: 49 lookups → 14 lookups (3.5x faster!)
// We need TWO shaders: one for horizontal pass, one for vertical pass
// Fragment Shader: Handles the per-pixel image processing

// HORIZONTAL PASS: Blur left-to-right
export const fragmentShaderSeparableGaussianH = `
precision highp float;

uniform sampler2D imageTexture;
uniform int kernelSize;
uniform float sigma;

out vec4 out_FragColor;

void main(void) {
  int radius = (kernelSize - 1) / 2;
  
  vec3 sum = vec3(0.0);
  float weightSum = 0.0;
  
  ivec2 pixelCoord = ivec2(gl_FragCoord.xy);
  
  // HORIZONTAL ONLY: Loop through x-direction, y stays the same
  for (int dx = -10; dx <= 10; dx++) {
    if (dx < -radius || dx > radius) continue;
    
    // 1D Gaussian weight: exp(-dx² / 2σ²)
    float weight = exp(-float(dx * dx) / (2.0 * sigma * sigma));
    
    // Sample along the horizontal line
    ivec2 sampleCoord = pixelCoord + ivec2(dx, 0);  // Notice: dy = 0
    vec4 sampleColor = texelFetch(imageTexture, sampleCoord, 0);
    
    sum += sampleColor.rgb * weight;
    weightSum += weight;
  }
  
  out_FragColor = vec4(sum / weightSum, 1.0);
}
`;

// VERTICAL PASS: Blur top-to-bottom
// This reads from the output of the horizontal pass!
export const fragmentShaderSeparableGaussianV = `
precision highp float;

uniform sampler2D imageTexture;  // This will be the output from horizontal pass!
uniform int kernelSize;
uniform float sigma;

out vec4 out_FragColor;

void main(void) {
  int radius = (kernelSize - 1) / 2;
  
  vec3 sum = vec3(0.0);
  float weightSum = 0.0;
  
  ivec2 pixelCoord = ivec2(gl_FragCoord.xy);
  
  // VERTICAL ONLY: Loop through y-direction, x stays the same
  for (int dy = -10; dy <= 10; dy++) {
    if (dy < -radius || dy > radius) continue;
    
    // 1D Gaussian weight
    float weight = exp(-float(dy * dy) / (2.0 * sigma * sigma));
    
    // Sample along the vertical line
    ivec2 sampleCoord = pixelCoord + ivec2(0, dy);  // Notice: dx = 0
    vec4 sampleColor = texelFetch(imageTexture, sampleCoord, 0);
    
    sum += sampleColor.rgb * weight;
    weightSum += weight;
  }
  
  out_FragColor = vec4(sum / weightSum, 1.0);
}
`;


// ---------
// 4. Denoising - Median Filtering
//----------------
// The median filter is non-linear - instead of averaging, we sort the
// neighborhood pixels and pick the MIDDLE value. This removes the 
// "salt and pepper" noise while keeping edges sharp
//
// Challenge: We can't use dynamic arrays or built-in sort in shaders.
// Solution: Use a sorting network - a fixed sequence of comparisons
//
// For 3x3 (9 pixels), we need 25 comparisons to fully sort.
// For 5x5 (25 pixels), it gets very expensive - we'll stick with 3x3.
export const fragmentShaderMedian = `
precision highp float;

uniform sampler2D imageTexture;

out vec4 out_FragColor;

// Swap two values if first > second (used in sorting network)
void swap(inout float a, inout float b) {
  float temp = min(a, b);
  b = max(a, b);
  a = temp;
}

void main(void) {
  ivec2 pixelCoord = ivec2(gl_FragCoord.xy);
  
  // For 3x3 median filter
  // Collect 9 values for each color channel
  float r[9], g[9], b[9];
  
  int index = 0;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      ivec2 sampleCoord = pixelCoord + ivec2(dx, dy);
      vec4 sampleColor = texelFetch(imageTexture, sampleCoord, 0);
      
      r[index] = sampleColor.r;
      g[index] = sampleColor.g;
      b[index] = sampleColor.b;
      index++;
    }
  }
  
  // Sorting network for 9 elements (25 compare-swap operations)
  // This is a Bose-Nelson sorting network - optimal for 9 elements
  // After these swaps, the arrays will be sorted!
  
  // Round 1
  swap(r[0], r[1]); swap(g[0], g[1]); swap(b[0], b[1]);
  swap(r[3], r[4]); swap(g[3], g[4]); swap(b[3], b[4]);
  swap(r[6], r[7]); swap(g[6], g[7]); swap(b[6], b[7]);
  
  // Round 2
  swap(r[1], r[2]); swap(g[1], g[2]); swap(b[1], b[2]);
  swap(r[4], r[5]); swap(g[4], g[5]); swap(b[4], b[5]);
  swap(r[7], r[8]); swap(g[7], g[8]); swap(b[7], b[8]);
  
  // Round 3
  swap(r[0], r[1]); swap(g[0], g[1]); swap(b[0], b[1]);
  swap(r[3], r[4]); swap(g[3], g[4]); swap(b[3], b[4]);
  swap(r[6], r[7]); swap(g[6], g[7]); swap(b[6], b[7]);
  
  // Round 4
  swap(r[0], r[3]); swap(g[0], g[3]); swap(b[0], b[3]);
  swap(r[3], r[6]); swap(g[3], g[6]); swap(b[3], b[6]);
  
  // Round 5
  swap(r[0], r[3]); swap(g[0], g[3]); swap(b[0], b[3]);
  swap(r[1], r[4]); swap(g[1], g[4]); swap(b[1], b[4]);
  swap(r[4], r[7]); swap(g[4], g[7]); swap(b[4], b[7]);
  
  // Round 6
  swap(r[1], r[4]); swap(g[1], g[4]); swap(b[1], b[4]);
  swap(r[2], r[5]); swap(g[2], g[5]); swap(b[2], b[5]);
  swap(r[5], r[8]); swap(g[5], g[8]); swap(b[5], b[8]);
  
  // Round 7
  swap(r[2], r[5]); swap(g[2], g[5]); swap(b[2], b[5]);
  swap(r[1], r[3]); swap(g[1], g[3]); swap(b[1], b[3]);
  swap(r[2], r[3]); swap(g[2], g[3]); swap(b[2], b[3]);
  
  // Round 8
  swap(r[4], r[6]); swap(g[4], g[6]); swap(b[4], b[6]);
  swap(r[5], r[6]); swap(g[5], g[6]); swap(b[5], b[6]);
  
  // Round 9
  swap(r[4], r[5]); swap(g[4], g[5]); swap(b[4], b[5]);
  
  // The median is now at index 4 (the middle element of 9)
  out_FragColor = vec4(r[4], g[4], b[4], 1.0);
}
`;

// -------------------------------------

export const fragmentShader = `
precision highp float;

// Input textures and parameters from our JavaScript
uniform sampler2D imageTexture; // The video frame
uniform int blurRadius;         // How much to blur (box blur)
uniform float colorScaleR;      // Red channel multiplier
uniform float colorScaleG;      // Green channel multiplier
uniform float colorScaleB;      // Blue channel multiplier
uniform bool invertColors;      // Whether to invert the final color

// Output color of the pixel
out vec4 out_FragColor;

void main(void) {
  vec4 textureValue = vec4(0.0, 0.0, 0.0, 0.0);
  
  // Box blur: Average the colors of surrounding pixels
  for (int i = -blurRadius; i <= blurRadius; i++) {
    for (int j = -blurRadius; j <= blurRadius; j++) {
      // Fetch pixel color using exact integer coordinates
      textureValue += texelFetch(
        imageTexture, 
        ivec2(i + int(gl_FragCoord.x), j + int(gl_FragCoord.y)), 
        0
      );
    }
  }
  
  // Divide by the total number of pixels sampled to get the average
  float numSamples = float((blurRadius * 2 + 1) * (blurRadius * 2 + 1));
  textureValue /= numSamples;

  // Apply color scaling
  vec3 colorScale = vec3(colorScaleR, colorScaleG, colorScaleB);
  out_FragColor = vec4(colorScale, 1.0) * textureValue;

  // Apply color inversion if requested
  if (invertColors) {
    out_FragColor = vec4(1.0, 1.0, 1.0, 0.0) - out_FragColor;
    out_FragColor.a = 1.0; // Ensure alpha remains opaque
  }
}
`;

// Helper Class for Render-To-Texture (RTT) Image Processing
export class TextureProcessor {
  constructor(width, height, processingMaterial) {
    this.width = width;
    this.height = height;

    // Create a separate scene and orthographic camera for 2D processing
    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    // Setup the render target (the canvas we draw to in memory)
    const renderTargetOptions = {
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
      format: THREE.RGBAFormat,
      type: THREE.FloatType, // High precision colors
    };
    this.renderTarget = new THREE.WebGLRenderTarget(width, height, renderTargetOptions);

    // Create a full-screen quad (rectangle) to draw the processed image onto
    const geometry = new THREE.BufferGeometry();
    const vertices = new Float32Array([
      -1, -1, 0,   1, -1, 0,   1, 1, 0, 
      -1, -1, 0,   1,  1, 0,  -1, 1, 0
    ]);
    geometry.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
    
    // Add the quad with our custom shader material to the processing scene
    this.quadMesh = new THREE.Mesh(geometry, processingMaterial);
    this.scene.add(this.quadMesh);
  }

  // Renders the processed image into the renderTarget
  process(renderer) {
    renderer.setRenderTarget(this.renderTarget);
    renderer.render(this.scene, this.camera);
    renderer.setRenderTarget(null); // Reset back to screen
  }
}