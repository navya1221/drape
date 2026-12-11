# Drape

A digital wardrobe with virtual try-on: upload a photo of yourself and photos of your clothes, pick an outfit, and see a generated image of you wearing it.

> Work in progress — full README coming soon.

## Architecture

```
Browser (public/)  →  Node/Express (server.js)  →  ngrok  →  Flask on Kaggle GPU (inference/)
                                                              ├─ AutoMasker (DensePose + SCHP)
                                                              └─ CatVTON pipeline (SD inpainting)
```

## Credits

Try-on model: [CatVTON](https://github.com/Zheng-Chong/CatVTON) by Zheng Chong et al. See their repository for its license.
