from django.urls import path

from . import persona_chat, views

urlpatterns = [
    path('personas/<int:campaign_id>/prepare/', persona_chat.prepare),
    path('personas/<int:campaign_id>/chat/', persona_chat.chat),
    path('personas/<int:campaign_id>/transcribe/', persona_chat.transcribe),
    path('agents/', views.AgentList.as_view()),
    path('sessions/', views.SessionListCreate.as_view()),
    path('sessions/<int:pk>/', views.SessionDetail.as_view()),
    path('sessions/<int:pk>/audio/', views.session_audio),
    path('personas/<int:campaign_id>/', views.PersonaDetail.as_view()),
]
